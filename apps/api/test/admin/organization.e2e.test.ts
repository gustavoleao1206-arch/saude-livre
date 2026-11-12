import {
  formatCnpj,
  LegalEntityPageSchema,
  LegalEntitySchema,
  type Unit,
  UnitPageSchema,
  UnitSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { cnpjFrom, expectNoInternalFields, signInAdmin, signInWith, unitId } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';

const IDEM = 'Idempotency-Key';

describe('administração: CNPJs e unidades (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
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

  describe('CNPJs', () => {
    it('cadastra CNPJ alfanumérico com máscara e minúsculas, recusa duplicado e DV inválido, e audita', async () => {
      const cnpj = cnpjFrom('AB1CD2EF0001');
      const masked = formatCnpj(cnpj).toLowerCase();
      let res = await admin.post('/legal-entities', {
        cnpj: masked,
        corporateName: '  Clínica  Fictícia Ltda ',
        tradeName: '',
      });
      expectStatus(res, 201);
      const created = LegalEntitySchema.parse(res.body);
      expect(created).toMatchObject({
        cnpj,
        corporateName: 'Clínica  Fictícia Ltda',
        tradeName: null,
        status: 'active',
        unitCount: 0,
      });

      // Mesmo CNPJ, outra grafia → duplicado (campo cnpj).
      res = await admin.post('/legal-entities', { cnpj, corporateName: 'Outra Razão' });
      expect(expectProblem(res, 409, 'organization.cnpj_duplicate').errors?.[0]?.path).toBe('cnpj');
      // DV errado e caracteres fora da máscara.
      res = await admin.post('/legal-entities', { cnpj: `${cnpj.slice(0, 12)}00`, corporateName: 'X Ltda' });
      expect(expectProblem(res, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['cnpj']);
      res = await admin.post('/legal-entities', { cnpj: `${cnpj}#`, corporateName: 'X Ltda' });
      expectProblem(res, 400, 'validation_failed');

      expect((await admin.get(`/legal-entities/${created.id}`)).body).toEqual(created);
      const event = (await events('legal_entity.created')).find((e) => e.actorUserId !== null);
      expect(event).toMatchObject({
        outcome: 'success',
        actorUserId: net.admin.id,
        entityType: 'legal_entity',
        entityId: created.id,
        entityLabel: 'Clínica  Fictícia Ltda',
        changes: { cnpj, corporateName: 'Clínica  Fictícia Ltda', tradeName: null },
      });
      expect(event!.unitName).not.toBeNull();
    });

    it('edita (só o que mudou vai para a auditoria), desativa e reativa de forma idempotente', async () => {
      const id = LegalEntityPageSchema.parse((await admin.get('/legal-entities')).body).items[0]!.id;
      let res = await admin.patch(`/legal-entities/${id}`, { tradeName: 'Nome Novo' });
      expectStatus(res, 200);
      expect(LegalEntitySchema.parse(res.body)).toMatchObject({ tradeName: 'Nome Novo', unitCount: 2 });
      // Sem mudança real: nada é gravado.
      expectStatus(await admin.patch(`/legal-entities/${id}`, { tradeName: 'Nome Novo' }), 200);
      expectProblem(await admin.patch(`/legal-entities/${id}`, {}), 400, 'validation_failed');
      expectProblem(await admin.patch(`/legal-entities/${id}`, { cnpj: '11222333000181' }), 400, 'validation_failed');

      const updated = await events('legal_entity.updated');
      expect(updated).toHaveLength(1);
      expect(updated[0]!.changes).toEqual({
        before: { tradeName: 'Demo Imunizações' },
        after: { tradeName: 'Nome Novo' },
      });

      res = await admin.post(`/legal-entities/${id}/deactivate`);
      expect(LegalEntitySchema.parse(res.body).status).toBe('inactive');
      expectStatus(await admin.post(`/legal-entities/${id}/deactivate`), 200);
      // As unidades não são desativadas em cascata.
      const units = UnitPageSchema.parse((await admin.get(`/units?legalEntityId=${id}`)).body).items;
      expect(units.map((u) => u.status)).toEqual(['active', 'active']);
      res = await admin.post(`/legal-entities/${id}/reactivate`);
      expect(LegalEntitySchema.parse(res.body).status).toBe('active');
      expect(await events('legal_entity.deactivated')).toHaveLength(1);
      expect(await events('legal_entity.reactivated')).toHaveLength(1);
    });

    it('lista com filtros, busca (curingas escapados e CNPJ com máscara) e paginação por cursor', async () => {
      for (const [i, name] of ['Alfa 100% Saúde', 'Beta Saúde', 'Gama Saúde'].entries()) {
        expectStatus(
          await admin.post('/legal-entities', { cnpj: cnpjFrom(`2233344400${i}1`), corporateName: name }),
          201,
        );
      }
      const all = LegalEntityPageSchema.parse((await admin.get('/legal-entities?limit=100')).body);
      expect(all.items.map((e) => e.corporateName)).toEqual([
        'Alfa 100% Saúde',
        'Beta Saúde',
        'Demo Imunizações Bahia e Ceará Ltda',
        'Gama Saúde',
        'Rede Demo Vacinas Nordeste Ltda',
      ]);
      expect(all.nextCursor).toBeNull();

      const search = async (q: string) =>
        LegalEntityPageSchema.parse((await admin.get(`/legal-entities?q=${encodeURIComponent(q)}`)).body).items.map(
          (e) => e.corporateName,
        );
      expect(await search('100%')).toEqual(['Alfa 100% Saúde']);
      expect(await search('%')).toEqual(['Alfa 100% Saúde']);
      expect(await search('_')).toEqual([]);
      expect(await search('saúde')).toHaveLength(3);
      expect(await search('12.abc.345')).toEqual(['Demo Imunizações Bahia e Ceará Ltda']);
      expect(await search('Rede Demo Vacinas')).toEqual(['Rede Demo Vacinas Nordeste Ltda']);
      expectProblem(await admin.get('/legal-entities?q=%00'), 400, 'validation_failed');

      // Página a página: sem repetição nem salto.
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const query: string = cursor ? `limit=2&cursor=${cursor}` : 'limit=2';
        const page = LegalEntityPageSchema.parse((await admin.get(`/legal-entities?${query}`)).body);
        expect(page.items.length).toBeLessThanOrEqual(2);
        seen.push(...page.items.map((e) => e.corporateName));
        cursor = page.nextCursor;
      } while (cursor);
      expect(seen).toEqual(all.items.map((e) => e.corporateName));

      const id = all.items[0]!.id;
      expectStatus(await admin.post(`/legal-entities/${id}/deactivate`), 200);
      const inactive = LegalEntityPageSchema.parse((await admin.get('/legal-entities?status=inactive')).body);
      expect(inactive.items.map((e) => e.id)).toEqual([id]);

      for (const query of ['cursor=@@', 'cursor=AAAA', 'limit=0', 'limit=101', 'status=x']) {
        expectProblem(await admin.get(`/legal-entities?${query}`), 400, 'validation_failed');
      }
    });

    it('cursor: renomear a razão social do último item da página não pula nem repete os demais', async () => {
      for (const [i, name] of ['Alfa Saúde', 'Beta Saúde'].entries()) {
        expectStatus(
          await admin.post('/legal-entities', { cnpj: cnpjFrom(`5566677700${i}1`), corporateName: name }),
          201,
        );
      }
      const all = LegalEntityPageSchema.parse((await admin.get('/legal-entities?limit=100')).body).items;
      const names = all.map((e) => e.corporateName);
      expect(names.slice(0, 2)).toEqual(['Alfa Saúde', 'Beta Saúde']);
      const first = LegalEntityPageSchema.parse((await admin.get('/legal-entities?limit=2')).body);
      expectStatus(await admin.patch(`/legal-entities/${all[1]!.id}`, { corporateName: 'Zz Beta Renomeada' }), 200);
      const rest: string[] = [];
      let cursor = first.nextCursor;
      while (cursor) {
        const page = LegalEntityPageSchema.parse((await admin.get(`/legal-entities?limit=2&cursor=${cursor}`)).body);
        rest.push(...page.items.map((e) => e.corporateName));
        cursor = page.nextCursor;
      }
      expect(rest).toEqual([...names.slice(2), 'Zz Beta Renomeada']);
    });

    it('id inexistente → 404; id inválido → 400 no parâmetro', async () => {
      const missing = '019a0000-0000-7000-8000-000000000999';
      expectProblem(await admin.get(`/legal-entities/${missing}`), 404, 'resource.not_found');
      expectProblem(
        await admin.patch(`/legal-entities/${missing}`, { tradeName: 'X Ltda' }),
        404,
        'resource.not_found',
      );
      expectProblem(await admin.post(`/legal-entities/${missing}/deactivate`), 404, 'resource.not_found');
      const problem = expectProblem(await admin.get('/legal-entities/nao-e-uuid'), 400, 'validation_failed');
      expect(problem.errors?.[0]?.path).toBe('id');
    });
  });

  describe('unidades', () => {
    const newUnit = (legalEntityId: string, code = 'mcz-02') => ({
      legalEntityId,
      name: 'Demo Maceió - Jatiúca',
      code,
      city: 'Maceió',
      uf: 'AL',
      timezone: 'America/Maceio',
      cnes: '123.456-7',
    });

    it('cadastra (código em maiúsculas, CNES normalizado), recusa código duplicado e CNPJ inativo ou inexistente', async () => {
      const legalEntityId = LegalEntityPageSchema.parse((await admin.get('/legal-entities')).body).items[0]!.id;
      let res = await admin.post('/units', newUnit(legalEntityId));
      expectStatus(res, 201);
      const unit = UnitSchema.parse(res.body);
      expect(unit).toMatchObject({ code: 'MCZ-02', cnes: '1234567', status: 'active', legalEntityId });
      expect(unit.legalEntityName).toBeTruthy();

      res = await admin.post('/units', { ...newUnit(legalEntityId), code: 'MCZ-01' });
      expect(expectProblem(res, 409, 'organization.unit_code_duplicate').errors?.[0]?.path).toBe('code');
      res = await admin.post('/units', newUnit('019a0000-0000-7000-8000-000000000999', 'NEW-01'));
      expect(expectProblem(res, 400, 'validation_failed').errors).toEqual([
        { path: 'legalEntityId', message: 'Selecione um CNPJ cadastrado' },
      ]);
      res = await admin.post('/units', { ...newUnit(legalEntityId, 'X'), uf: 'XX', timezone: 'Europe/Lisbon' });
      expect(
        expectProblem(res, 400, 'validation_failed')
          .errors?.map((e) => e.path)
          .sort(),
      ).toEqual(['code', 'timezone', 'uf']);

      expectStatus(await admin.post(`/legal-entities/${legalEntityId}/deactivate`), 200);
      res = await admin.post('/units', newUnit(legalEntityId, 'NEW-02'));
      expect(expectProblem(res, 409, 'organization.legal_entity_inactive').errors?.[0]?.path).toBe('legalEntityId');

      const [event] = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'unit.created', actorUserId: net.admin.id } }),
      );
      expect(event).toMatchObject({ unitId: unit.id, unitName: unit.name, entityLabel: 'MCZ-02' });
      expect(event!.changes).toMatchObject({ unitCode: 'MCZ-02', cnes: '1234567', legalEntityId });
    });

    it('edita, desativa e reativa; regras do CNPJ inativo e da última unidade ativa', async () => {
      const mcz = unitId(net, 'MCZ-01');
      let res = await admin.patch(`/units/${mcz}`, { name: 'Demo Maceió - Ponta Verde II', code: 'mcz-10', cnes: '' });
      expectStatus(res, 200);
      expect(UnitSchema.parse(res.body)).toMatchObject({
        code: 'MCZ-10',
        cnes: null,
        name: 'Demo Maceió - Ponta Verde II',
      });
      res = await admin.patch(`/units/${mcz}`, { code: 'REC-01' });
      expectProblem(res, 409, 'organization.unit_code_duplicate');
      const [updated] = await inTenant(owner, net.tenantId, (tx) =>
        tx.auditEvent.findMany({ where: { action: 'unit.updated' } }),
      );
      expect(updated!.changes).toEqual({
        before: { name: 'Demo Maceió - Ponta Verde', unitCode: 'MCZ-01' },
        after: { name: 'Demo Maceió - Ponta Verde II', unitCode: 'MCZ-10' },
      });

      const unit = UnitSchema.parse((await admin.get(`/units/${mcz}`)).body);
      expectStatus(await admin.post(`/legal-entities/${unit.legalEntityId}/deactivate`), 200);
      expectProblem(
        await admin.patch(`/units/${mcz}`, { city: 'Arapiraca' }),
        409,
        'organization.legal_entity_inactive',
      );
      res = await admin.post(`/units/${mcz}/deactivate`);
      expect(UnitSchema.parse(res.body).status).toBe('inactive');
      expectProblem(await admin.post(`/units/${mcz}/reactivate`), 409, 'organization.legal_entity_inactive');
      expectStatus(await admin.post(`/legal-entities/${unit.legalEntityId}/reactivate`), 200);
      expect(UnitSchema.parse((await admin.post(`/units/${mcz}/reactivate`)).body).status).toBe('active');

      // A rede nunca fica sem unidade ativa (ninguém teria contexto de trabalho).
      for (const code of ['REC-01', 'SSA-01', 'FOR-01']) {
        expectStatus(await admin.post(`/units/${unitId(net, code)}/deactivate`), 200);
      }
      const last = expectProblem(await admin.post(`/units/${mcz}/deactivate`), 400, 'validation_failed');
      expect(last.detail).toMatch(/ao menos uma unidade ativa/);
      expectStatus(await admin.get('/me'), 200);
    });

    it('lista com filtros (CNPJ, situação, busca) e paginação', async () => {
      const all = UnitPageSchema.parse((await admin.get('/units')).body);
      expect(all.items.map((u) => u.code)).toEqual(['FOR-01', 'MCZ-01', 'REC-01', 'SSA-01']);
      const legalEntityId = all.items.find((u) => u.code === 'SSA-01')!.legalEntityId;
      const byLe = UnitPageSchema.parse((await admin.get(`/units?legalEntityId=${legalEntityId}`)).body);
      expect(byLe.items.map((u) => u.code)).toEqual(['FOR-01', 'SSA-01']);
      const byQ = UnitPageSchema.parse((await admin.get('/units?q=recife')).body);
      expect(byQ.items.map((u) => u.code)).toEqual(['REC-01']);
      expect(UnitPageSchema.parse((await admin.get('/units?q=_')).body).items).toEqual([]);

      const pages: Unit[][] = [];
      let cursor: string | null = null;
      do {
        const page = UnitPageSchema.parse((await admin.get(`/units?limit=3${cursor ? `&cursor=${cursor}` : ''}`)).body);
        pages.push(page.items);
        cursor = page.nextCursor;
      } while (cursor);
      expect(pages.map((p) => p.length)).toEqual([3, 1]);
      expect(pages.flat().map((u) => u.code)).toEqual(['FOR-01', 'MCZ-01', 'REC-01', 'SSA-01']);
      // Cursor de outra lista → inválido.
      const leCursor = LegalEntityPageSchema.parse((await admin.get('/legal-entities?limit=1')).body).nextCursor!;
      expectProblem(await admin.get(`/units?cursor=${leCursor}`), 400, 'validation_failed');
      const forged = Buffer.from(JSON.stringify(['id', legalEntityId])).toString('base64url');
      expectProblem(await admin.get(`/units?cursor=${forged}`), 400, 'validation_failed');
    });

    it('cursor: renomear o último item da página não pula nem repete os demais', async () => {
      const codes = async (cursor: string | null): Promise<string[]> => {
        const seen: string[] = [];
        while (cursor) {
          const page = UnitPageSchema.parse((await admin.get(`/units?limit=2&cursor=${cursor}`)).body);
          seen.push(...page.items.map((u) => u.code));
          cursor = page.nextCursor;
        }
        return seen;
      };
      // Para um nome posterior: as seguintes continuam aparecendo (a renomeada reaparece no fim).
      let first = UnitPageSchema.parse((await admin.get('/units?limit=2')).body);
      expect(first.items.map((u) => u.code)).toEqual(['FOR-01', 'MCZ-01']);
      expectStatus(await admin.patch(`/units/${unitId(net, 'MCZ-01')}`, { name: 'Zz Unidade Renomeada' }), 200);
      expect(await codes(first.nextCursor)).toEqual(['REC-01', 'SSA-01', 'MCZ-01']);
      // Para um nome anterior: nada da página já vista se repete.
      first = UnitPageSchema.parse((await admin.get('/units?limit=2')).body);
      expect(first.items.map((u) => u.code)).toEqual(['FOR-01', 'REC-01']);
      expectStatus(await admin.patch(`/units/${unitId(net, 'REC-01')}`, { name: 'Aa Unidade Renomeada' }), 200);
      expect(await codes(first.nextCursor)).toEqual(['SSA-01', 'MCZ-01']);
    });
  });

  describe('Idempotency-Key nos cadastros', () => {
    it('repetição devolve o mesmo resultado sem duplicar; outro corpo com a mesma chave → conflict.idempotency', async () => {
      const legalEntityId = LegalEntityPageSchema.parse((await admin.get('/legal-entities')).body).items[0]!.id;
      const body = {
        legalEntityId,
        name: 'Demo Arapiraca',
        code: 'ARA-01',
        city: 'Arapiraca',
        uf: 'AL',
        timezone: 'America/Maceio',
      };
      const headers = { [IDEM]: 'c1f0d3a2-unidade-arapiraca' };
      const first = await admin.post('/units', body, { headers });
      expectStatus(first, 201);
      const again = await admin.post('/units', body, { headers });
      expectStatus(again, 201);
      expect(again.body).toEqual(first.body);
      expect(await inTenant(owner, net.tenantId, (tx) => tx.unit.count({ where: { code: 'ARA-01' } }))).toBe(1);
      expect(await events('unit.created')).toHaveLength(5); // 4 do bootstrap + 1

      const conflict = await admin.post('/units', { ...body, name: 'Outro nome' }, { headers });
      expect(expectProblem(conflict, 409, 'conflict.idempotency').detail).toMatch(/outra solicitação/);
      // A mesma chave em outra rota também é outra solicitação.
      expectProblem(
        await admin.post('/legal-entities', { cnpj: cnpjFrom('998877660001'), corporateName: 'Y Ltda' }, { headers }),
        409,
        'conflict.idempotency',
      );
      // Chave inválida.
      const invalid = await admin.post('/units', body, { headers: { [IDEM]: 'curta' } });
      expect(expectProblem(invalid, 400, 'validation_failed').errors?.[0]?.path).toBe('Idempotency-Key');

      // Falha da operação libera a chave: a nova tentativa com a mesma chave executa de novo.
      const dupHeaders = { [IDEM]: 'chave-de-um-cadastro-que-falha' };
      expectProblem(
        await admin.post('/units', { ...body, code: 'MCZ-01' }, { headers: dupHeaders }),
        409,
        'organization.unit_code_duplicate',
      );
      expectStatus(await admin.post('/units', { ...body, code: 'ARA-02' }, { headers: dupHeaders }), 201);

      // A chave vence em 24 h: depois disso, a mesma chave é uma nova solicitação (executa de novo).
      const now = t.clock.now().getTime();
      await inTenant(owner, net.tenantId, (tx) =>
        tx.idempotencyKey.updateMany({
          data: { createdAt: new Date(now - 25 * 3_600_000), expiresAt: new Date(now - 3_600_000) },
        }),
      );
      expectProblem(await admin.post('/units', body, { headers }), 409, 'organization.unit_code_duplicate');
    });
  });

  it('só administração de REDE: gerente e recepção recebem 403 (auditado)', async () => {
    const manager = await signInWith(t, net.manager.email, net.manager.password);
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    for (const browser of [manager, reception]) {
      expectProblem(await browser.get('/legal-entities'), 403, 'access.forbidden');
      expectProblem(await browser.get('/units'), 403, 'access.forbidden');
      expectProblem(await browser.post('/units', {}), 403, 'access.forbidden');
      expectProblem(await browser.get(`/units/${unitId(net, 'MCZ-01')}`), 403, 'access.forbidden');
    }
    const denied = await events('auth.access_denied');
    expect(denied).toHaveLength(8);
    expect(denied[0]!.changes).toMatchObject({ permission: 'admin.units.manage', scope: 'network' });
  });
});
