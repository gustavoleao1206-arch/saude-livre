import { CatalogVaccinePageSchema, VaccinePageSchema, VaccineProductSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { criarApresentacao, criarVacina } from '../support/catalog.js';
import { createOwnerClient } from '../support/db.js';

/**
 * T-0097: a investigação do "0 apresentações ativas" (`.ai/reports/T-0097-diagnostico.md`). O número do catálogo é o
 * do cadastro, e a tela nova separa os casos que a antiga juntava num zero só: nenhuma apresentação, todas
 * desativadas, alguma ativa e sem permissão.
 */
describe('catálogo: a contagem das apresentações ativas (sl_test)', () => {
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
  afterEach(() => t.close());
  afterAll(() => owner.$disconnect());

  it('separa nenhuma, todas desativadas, ativa e sem permissão; a rota antiga conta igual', async () => {
    await criarVacina(admin, 'Vacina sem apresentação');
    const desativadas = await criarVacina(admin, 'Vacina com desativadas');
    const ativas = await criarVacina(admin, 'Vacina com ativa');
    for (const [vacina, nome] of [
      [desativadas, 'Antiga'],
      [ativas, 'Antiga da ativa'],
    ] as const) {
      const id = await criarApresentacao(admin, vacina, nome);
      expectStatus(await admin.post(`/vaccine-products/${id}/deactivate`, { version: 1 }), 200);
    }
    const ativa = await criarApresentacao(admin, ativas, 'Atual');

    const unitId = net.reception.unitId;
    const lista = async (filtro = '') => {
      const res = await admin.get(`/catalog/vaccines?unitId=${unitId}&mode=management${filtro}`);
      expectStatus(res, 200);
      return CatalogVaccinePageSchema.parse(res.body).items;
    };
    const casos = Object.fromEntries(
      (await lista()).map((v) => [
        v.name,
        [v.activeProducts, v.inactiveProducts, v.management!.registrationIssues[0]?.code ?? null],
      ]),
    );
    expect(casos).toEqual({
      'Vacina sem apresentação': [0, 0, 'no_presentation'],
      'Vacina com desativadas': [0, 1, 'presentations_inactive'],
      'Vacina com ativa': [1, 1, 'ncm_missing'],
    });
    for (const [filtro, nomes] of [
      ['none', ['Vacina sem apresentação']],
      ['inactive', ['Vacina com desativadas']],
      ['with', ['Vacina com ativa']],
      ['without', ['Vacina com desativadas', 'Vacina sem apresentação']],
    ] as const)
      expect((await lista(`&presentation=${filtro}`)).map((v) => v.name)).toEqual(nomes);

    // A tela anterior lê `GET /vaccines`: a conta é a mesma, então nenhuma tela mostra zero por engano.
    const antiga = VaccinePageSchema.parse((await admin.get('/vaccines')).body);
    expect(Object.fromEntries(antiga.items.map((v) => [v.name, v.productCount]))).toEqual({
      'Vacina sem apresentação': 0,
      'Vacina com desativadas': 0,
      'Vacina com ativa': 1,
    });

    // Desativar muda na hora, sem nada guardado no meio.
    const { version } = VaccineProductSchema.parse((await admin.get(`/vaccine-products/${ativa}`)).body);
    expectStatus(await admin.post(`/vaccine-products/${ativa}/deactivate`, { version }), 200);
    expect((await lista('&presentation=inactive')).map((v) => v.name)).toEqual([
      'Vacina com ativa',
      'Vacina com desativadas',
    ]);

    // Sem permissão a resposta é a recusa, nunca uma lista com zeros.
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await recepcao.get(`/catalog/vaccines?unitId=${unitId}&mode=management`), 403, 'access.forbidden');
  });
});
