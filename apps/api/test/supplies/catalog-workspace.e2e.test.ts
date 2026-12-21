import {
  addDays,
  CATALOG_INDICATOR_FILTERS,
  CatalogClinicalSchema,
  CatalogCommercialSchema,
  CatalogCompareSchema,
  CatalogHistoryPageSchema,
  type CatalogIndicatorKey,
  CatalogIndicatorsSchema,
  CatalogIntegrationsSchema,
  CatalogProductPageSchema,
  CatalogSimilarSchema,
  CatalogStockSchema,
  CatalogVaccineDetailSchema,
  type CatalogVaccinePage,
  CatalogVaccinePageSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { CatalogFactsService } from '../../src/modules/catalog/catalog-facts.service.js';
import { todayIn } from '../../src/modules/patients/patient-rules.js';
import { createUser, signInAdmin, signInWith, systemRoleIds, unitId } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { abrirPendente, abrirSaldo, criarApresentacao, criarVacina } from '../support/catalog.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { gtinValido } from '../support/supplies.js';

/**
 * ADR-0060 (contratos 0.79.0): a lista, os indicadores, a ficha e a comparação do catálogo. Cenário sintético:
 * - "Meningocócica ACWY": Alfa (12 disponíveis e 3 reservadas na MCZ, 5 na REC) e Beta (sem saldo, sem fabricante na
 *   RNDS e sem NCM); preço de R$ 300,00 na rede e R$ 320,00 na MCZ;
 * - "Pneumocócica 20-valente": sem apresentação, 4 doses do saldo inicial pendentes na MCZ;
 * - "Febre amarela": uma apresentação desativada, com preço de rede;
 * - "Rotavírus": desativada.
 */
describe('ADR-0060: lista, indicadores, ficha e comparação do catálogo (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let recepcao: TestBrowser;
  let mcz: string;
  let rec: string;
  let hoje: string;
  let acwy: string;
  let pneumo: string;
  let febre: string;
  let rota: string;
  let alfa: string;
  let beta: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    recepcao = await signInWith(t, net.reception.email, net.reception.password);
    mcz = unitId(net, 'MCZ-01');
    rec = unitId(net, 'REC-01');
    // O dia da unidade: em UTC, depois das 21h de Maceió já é amanhã.
    hoje = todayIn('America/Maceio', t.clock.now());
    acwy = await criarVacina(admin, 'Meningocócica ACWY', {
      abbreviation: 'MenACWY',
      sipniCode: '74',
      cardGroup: 'meningo_acwy',
    });
    pneumo = await criarVacina(admin, 'Pneumocócica 20-valente', { abbreviation: 'VPC20' });
    febre = await criarVacina(admin, 'Febre amarela', { route: 'subcutaneous', sipniCode: '14' });
    rota = await criarVacina(admin, 'Rotavírus', { route: 'oral' });
    expectStatus(await admin.post(`/vaccines/${rota}/deactivate`, { version: 1 }), 200);
    alfa = await criarApresentacao(admin, acwy, 'Alfa', {
      manufacturer: 'Laboratório Norte',
      rndsManufacturerCode: '27880',
      ncm: '30024129',
      gtin: gtinValido('789100031560'),
      vialsPerPack: 10,
    });
    beta = await criarApresentacao(admin, acwy, 'Beta', { manufacturer: 'Laboratório Sul' });
    const antiga = await criarApresentacao(admin, febre, 'Antiga', { ncm: '30024129' });
    expectStatus(await admin.post(`/vaccine-products/${antiga}/deactivate`, { version: 1 }), 200);
    const lote = { productId: alfa, expiresOn: addDays(hoje, 200), unitCost: '100.0000' };
    await abrirSaldo(owner, net, { ...lote, unitId: mcz, lotNumber: 'LOTE-MCZ', doses: 15, reserved: 3 });
    await abrirSaldo(owner, net, { ...lote, unitId: rec, lotNumber: 'LOTE-REC', doses: 5 });
    await abrirPendente(owner, net, { unitId: mcz, vaccineId: pneumo, doses: 4 });
    for (const [itemId, unidade, price] of [
      [acwy, null, '300.00'],
      [acwy, mcz, '320.00'],
      [febre, null, '90.00'],
    ])
      expectStatus(
        await admin.post('/sale-prices', { itemKind: 'vaccine', itemId, unitId: unidade, price }, chave()),
        201,
      );
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await t.close();
  });
  afterAll(() => owner.$disconnect());

  const vacinas = async (nav: TestBrowser, filtro = '', unidade = mcz): Promise<CatalogVaccinePage> => {
    const res = await nav.get(`/catalog/vaccines?unitId=${unidade}${filtro}`);
    expectStatus(res, 200);
    return CatalogVaccinePageSchema.parse(res.body);
  };
  const nomes = async (nav: TestBrowser, filtro = '', unidade = mcz) =>
    (await vacinas(nav, filtro, unidade)).items.map((v) => v.name);
  const GESTAO = '&mode=management';

  it('a lista traz doses da unidade, outras unidades autorizadas e o preço da vacina', async () => {
    const { items, total, sources } = await vacinas(gerente);
    expect(sources).toEqual({ stock: 'ok', prices: 'ok', deliveries: 'restricted' });
    expect(total).toBe(3);
    const linha = items.find((v) => v.id === acwy)!;
    expect(linha).toMatchObject({
      activeProducts: 2,
      inactiveProducts: null,
      availability: { state: 'available', doses: 12, pendingDoses: 0 },
      elsewhere: [{ unitId: rec, doses: 5 }],
      price: { state: 'set', amount: '320.00', source: 'unit' },
      management: null,
    });
    expect(linha.products.map((p) => [p.tradeName, p.availability.doses])).toEqual([
      ['Alfa', 12],
      ['Beta', 0],
    ]);
    // Doses que existem sem apresentação não entram no disponível, e são ditas.
    expect(items.find((v) => v.id === pneumo)).toMatchObject({
      availability: { state: 'none', doses: 0, pendingDoses: 4 },
      price: { state: 'missing', amount: null },
    });
    // Na REC vale o preço da rede; a outra unidade passa a ser a MCZ.
    const naRec = (await vacinas(gerente, '', rec)).items.find((v) => v.id === acwy)!;
    expect(naRec).toMatchObject({
      availability: { doses: 5 },
      elsewhere: [{ unitId: mcz, doses: 12 }],
      price: { amount: '300.00', source: 'network' },
    });
    // A recepção só tem a MCZ: nada diz que existe saldo em outra unidade.
    expect((await vacinas(recepcao)).items.find((v) => v.id === acwy)!.elsewhere).toEqual([]);
    expectProblem(await recepcao.get(`/catalog/vaccines?unitId=${rec}`), 400, 'validation_failed');
  });

  it('a busca olha todo o conjunto: sem acento, por sigla, GTIN, registro, fabricante e nome alternativo', async () => {
    const { version } = (await admin.get(`/vaccines/${febre}`)).body as { version: number };
    expectStatus(
      await admin.put(`/catalog/vaccines/${febre}/aliases`, {
        version,
        aliases: [{ alias: 'Vacina do viajante', kind: 'popular' }],
      }),
      200,
    );
    for (const [q, esperado] of [
      ['meningococica', ['Meningocócica ACWY']],
      ['VPC20', ['Pneumocócica 20-valente']],
      ['VPC 20', ['Pneumocócica 20-valente']],
      ['pneumo 20', ['Pneumocócica 20-valente']],
      [gtinValido('789100031560'), ['Meningocócica ACWY']],
      ['laboratorio norte', ['Meningocócica ACWY']],
      ['viajante', ['Febre amarela']],
      ['rotavirus', []],
      ['nada parecido', []],
    ] as const)
      expect(await nomes(recepcao, `&q=${encodeURIComponent(q)}`), q).toEqual(esperado);
    // A busca diz por que cada item apareceu.
    expect((await vacinas(recepcao, '&q=viajante')).items[0]!.match).toEqual({
      field: 'alias',
      text: 'Vacina do viajante',
    });
    // Na Gestão, a desativada aparece com o filtro.
    expect(await nomes(gerente, `${GESTAO}&status=all&q=rotavirus`)).toEqual(['Rotavírus']);
    const produtos = CatalogProductPageSchema.parse(
      (await recepcao.get(`/catalog/products?unitId=${mcz}&q=beta`)).body,
    );
    expect(produtos.items.map((p) => [p.tradeName, p.vaccine.name, p.price.amount])).toEqual([
      ['Beta', 'Meningocócica ACWY', '320.00'],
    ]);
  });

  it('os filtros se combinam, e cada indicador é o tamanho da lista que ele abre', async () => {
    expect(await nomes(recepcao, '&stock=available')).toEqual(['Meningocócica ACWY']);
    expect(await nomes(recepcao, '&stock=none&price=set')).toEqual(['Febre amarela']);
    expect(await nomes(recepcao, '&route=subcutaneous')).toEqual(['Febre amarela']);
    expect(await nomes(recepcao, '&manufacturer=LABORATORIO%20SUL')).toEqual(['Meningocócica ACWY']);
    expect(await nomes(recepcao, '&immunizerType=unset&order=name_desc')).toEqual([
      'Pneumocócica 20-valente',
      'Meningocócica ACWY',
      'Febre amarela',
    ]);
    expect(await nomes(gerente, `${GESTAO}&integration=manufacturer_missing`)).toEqual(['Meningocócica ACWY']);
    expect(await nomes(gerente, `${GESTAO}&registration=ncm_missing`)).toEqual(['Meningocócica ACWY']);
    // Filtro de gestão no Atendimento é recusado, não ignorado.
    expectProblem(await recepcao.get(`/catalog/vaccines?unitId=${mcz}&registration=any`), 400, 'validation_failed');

    for (const status of ['active', 'all', 'inactive']) {
      const res = await gerente.get(`/catalog/indicators?unitId=${mcz}&status=${status}`);
      expectStatus(res, 200);
      const i = CatalogIndicatorsSchema.parse(res.body);
      const numeros: Record<CatalogIndicatorKey, number | null> = {
        registered: i.registered.total,
        inStock: i.inStock,
        withoutActivePresentation: i.withoutActivePresentation.total,
        integration: i.integration.total,
        withoutPrice: i.withoutPrice,
        incomplete: i.incomplete.total,
      };
      for (const [chaveDoCartao, filtro] of Object.entries(CATALOG_INDICATOR_FILTERS)) {
        const query = new URLSearchParams({ mode: 'management', status, ...filtro }).toString();
        expect((await vacinas(gerente, `&${query}`)).total, `${status} ${chaveDoCartao}`).toBe(
          numeros[chaveDoCartao as CatalogIndicatorKey],
        );
      }
      if (status === 'active')
        expect(i).toMatchObject({
          registered: { total: 3, active: 3, inactive: 1 },
          inStock: 1,
          withoutActivePresentation: { total: 2, none: 1, inactive: 1 },
          integration: { total: 2, sipniMissing: 1, manufacturerMissing: 1, deliveryFailed: 0 },
          withoutPrice: 1,
          incomplete: { total: 3, withoutPresentation: 2, ncmMissing: 1 },
        });
    }
  });

  it('pagina sem repetir nem pular, e recusa o cursor de outra ordem', async () => {
    for (const order of ['name', 'name_desc', 'doses_desc', 'price_asc', 'updated_desc']) {
      const todos = await nomes(gerente, `${GESTAO}&status=all&order=${order}`);
      expect(todos).toHaveLength(4);
      const vistos: string[] = [];
      let cursor = '';
      do {
        const page = await vacinas(gerente, `${GESTAO}&status=all&order=${order}&limit=1${cursor}`);
        vistos.push(...page.items.map((v) => v.name));
        cursor = page.nextCursor ? `&cursor=${encodeURIComponent(page.nextCursor)}` : '';
      } while (cursor);
      expect(vistos, order).toEqual(todos);
    }
    const { nextCursor } = await vacinas(gerente, '&limit=1&order=name');
    expectProblem(
      await gerente.get(
        `/catalog/vaccines?unitId=${mcz}&limit=1&order=price_asc&cursor=${encodeURIComponent(nextCursor!)}`,
      ),
      400,
      'validation_failed',
    );
  });

  it('uma fonte que falha avisa e não vira zero; o resto da tela segue', async () => {
    vi.spyOn(CatalogFactsService.prototype, 'readLots').mockRejectedValue(new Error('banco fora'));
    const page = await vacinas(gerente, GESTAO);
    expect(page.sources).toMatchObject({ stock: 'unavailable', prices: 'ok' });
    expect(page.items.find((v) => v.id === acwy)).toMatchObject({
      availability: { state: 'unavailable', doses: null, pendingDoses: null },
      price: { amount: '320.00' },
    });
    // Com filtro que depende dela, não há lista parcial.
    expect(await vacinas(gerente, `${GESTAO}&stock=available`)).toMatchObject({
      items: [],
      total: null,
      blockedBy: ['stock'],
    });
    const indicadores = CatalogIndicatorsSchema.parse((await gerente.get(`/catalog/indicators?unitId=${mcz}`)).body);
    expect(indicadores).toMatchObject({ inStock: null, withoutPrice: 1, registered: { total: 3 } });
    expectStatus(await gerente.get(`/catalog/vaccines/${acwy}?unitId=${mcz}${GESTAO}`), 200);

    // Na aba Comercial, contratos fora do ar não levam junto o preço, o custo e os pacotes.
    vi.spyOn(CatalogFactsService.prototype, 'readContracts').mockRejectedValue(new Error('banco fora'));
    const comercial = CatalogCommercialSchema.parse(
      (await admin.get(`/catalog/vaccines/${acwy}/commercial?unitId=${mcz}${GESTAO}`)).body,
    );
    expect(comercial).toMatchObject({
      sources: { costs: 'ok', packages: 'ok', contracts: 'unavailable' },
      contracts: null,
      packages: [],
    });
    expect(comercial.prices[0]).toMatchObject({ price: { amount: '320.00' }, cost: { perDose: '100.0000' } });
  });

  it('envios ao DataSUS: quem só os vê em outra unidade recebe "sem acesso", não zero', async () => {
    const papel = async (name: string, permissions: string[]) => {
      const res = await admin.post('/roles', { name, scope: 'unit', permissions });
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const memberships = [
      { roleId: await papel('Só estoque', ['stock.read']), unitId: mcz },
      { roleId: await papel('Estoque e sala', ['stock.read', 'applications.read']), unitId: rec },
    ];
    const nav = (await createUser(t, admin, { memberships }, { login: true })).browser!;
    expect((await vacinas(nav, GESTAO)).sources.deliveries).toBe('restricted');
    expect((await vacinas(nav, GESTAO, rec)).sources.deliveries).toBe('ok');
    const integracoes = CatalogIntegrationsSchema.parse(
      (await nav.get(`/catalog/vaccines/${acwy}/integrations?unitId=${mcz}`)).body,
    );
    expect(integracoes).toMatchObject({ deliveries: null, sources: { deliveries: 'restricted' } });
  });

  it('bloqueio, vencido e reserva saem do disponível, igual à Central do estoque; esgotado é zero de verdade', async () => {
    await abrirSaldo(owner, net, {
      unitId: mcz,
      productId: alfa,
      expiresOn: addDays(hoje, -1),
      lotNumber: 'LOTE-VENCIDO',
      doses: 7,
    });
    const { units } = CatalogStockSchema.parse(
      (await gerente.get(`/catalog/vaccines/${acwy}/stock?unitId=${mcz}${GESTAO}`)).body,
    );
    const lote = units[0]!.products.flatMap((p) => p.lots ?? []).find((l) => l.lotNumber === 'LOTE-MCZ')!;
    const bloquear = (doses: number) =>
      admin.post(
        '/stock/blocks',
        { unitId: mcz, lotId: lote.lotId, doses, origin: 'manual', reason: 'Conferência sintética do estoque' },
        chave(),
      );
    expectStatus(await bloquear(4), 201);

    const conferir = async (disponivel: number, bloqueada: number) => {
      const ficha = CatalogStockSchema.parse(
        (await gerente.get(`/catalog/vaccines/${acwy}/stock?unitId=${mcz}${GESTAO}`)).body,
      ).units[0]!;
      expect(ficha).toMatchObject({
        physical: 22,
        reserved: 3,
        blocked: bloqueada,
        expired: 7,
        available: disponivel,
      });
      const central = (await gerente.get(`/stock/center?unitId=${mcz}`)).body as {
        rows: { vaccineId: string; available: number; physical: number }[];
      };
      expect(central.rows.find((r) => r.vaccineId === acwy)).toMatchObject({ physical: 22, available: disponivel });
      return (await vacinas(gerente, GESTAO)).items.find((v) => v.id === acwy)!.availability;
    };
    expect(await conferir(8, 4)).toMatchObject({ state: 'available', doses: 8 });
    expectStatus(await bloquear(8), 201);
    expect(await conferir(0, 12)).toMatchObject({ state: 'none', doses: 0 });
    expect(await nomes(gerente, `${GESTAO}&stock=available`)).not.toContain('Meningocócica ACWY');
  });

  it('dose com custo zero (bonificação) tem custo conhecido, e não "sem custo"', async () => {
    const gama = await criarApresentacao(admin, pneumo, 'Gama');
    await abrirSaldo(owner, net, {
      unitId: mcz,
      productId: gama,
      expiresOn: addDays(hoje, 200),
      lotNumber: 'LOTE-ZERO',
      doses: 2,
      unitCost: '0.0000',
    });
    expectStatus(
      await admin.post('/sale-prices', { itemKind: 'vaccine', itemId: pneumo, unitId: null, price: '50.00' }, chave()),
      201,
    );
    const { prices } = CatalogCommercialSchema.parse(
      (await gerente.get(`/catalog/vaccines/${pneumo}/commercial?unitId=${mcz}${GESTAO}`)).body,
    );
    expect(prices[0]!.cost).toEqual({ perDose: '0.0000', uncostedDoses: 0, grossMarginPercent: 100 });
  });

  it('cada perfil recebe só o que pode: custo, pendência, lote e auditoria não saem da API', async () => {
    const ficha = (nav: TestBrowser, aba = '', modo = GESTAO) =>
      nav.get(`/catalog/vaccines/${acwy}${aba}?unitId=${mcz}${modo}`);

    // Recepção (vende, não vê o estoque por dentro): só o Atendimento.
    for (const aba of ['', '/stock', '/commercial', '/clinical'])
      expectProblem(await ficha(recepcao, aba), 403, 'access.forbidden');
    for (const aba of ['/integrations', '/history'])
      expectProblem(await ficha(recepcao, aba, ''), 403, 'access.forbidden');
    const detalhe = CatalogVaccineDetailSchema.parse((await ficha(recepcao, '', '')).body);
    expect(detalhe).toMatchObject({ record: null, row: { management: null, inactiveProducts: null } });
    expect(detalhe.products.map((p) => p.record)).toEqual([null, null]);
    expect(JSON.stringify(detalhe)).not.toMatch(/ncm|sipni|cost|margin/i);
    const estoque = CatalogStockSchema.parse((await ficha(recepcao, '/stock', '')).body);
    expect(estoque.units).toHaveLength(1);
    expect(estoque.units[0]).toMatchObject({ physical: 15, reserved: 3, available: 12, blocked: 0, expired: 0 });
    expect(JSON.stringify(estoque)).not.toContain('LOTE-');
    const comercial = CatalogCommercialSchema.parse((await ficha(recepcao, '/commercial', '')).body);
    expect(comercial.prices).toHaveLength(1);
    expect(comercial.prices[0]).toMatchObject({ unitId: mcz, cost: null, price: { amount: '320.00' } });
    expectProblem(await recepcao.get(`/catalog/indicators?unitId=${mcz}`), 403, 'access.forbidden');
    // Nem o filtro diz que existe apresentação desativada.
    for (const filtro of ['none', 'inactive'])
      expectProblem(
        await recepcao.get(`/catalog/vaccines?unitId=${mcz}&presentation=${filtro}`),
        400,
        'validation_failed',
      );
    expectProblem(await recepcao.get(`/catalog/similar?name=Febre`), 403, 'access.forbidden');

    // Nem o administrador recebe custo, lote ou cadastro no Atendimento.
    expect(CatalogCommercialSchema.parse((await ficha(admin, '/commercial', '')).body).prices[0]!.cost).toBeNull();
    expect(JSON.stringify((await ficha(admin, '/stock', '')).body)).not.toContain('LOTE-');

    // Gerente: lotes, custo e margem das unidades dele. (320 - 100) / 320 = 68,8%; (300 - 100) / 300 = 66,7%.
    const doGerente = CatalogStockSchema.parse((await ficha(gerente, '/stock')).body);
    expect(doGerente.units.map((u) => [u.unitId, u.available])).toEqual([
      [mcz, 12],
      [rec, 5],
    ]);
    expect(doGerente.units[0]!.products.find((p) => p.productId === alfa)!.lots).toEqual([
      expect.objectContaining({ lotNumber: 'LOTE-MCZ', available: 12, recalled: false, band: 'd181_plus' }),
    ]);
    const precos = CatalogCommercialSchema.parse((await ficha(gerente, '/commercial')).body).prices;
    expect(precos.map((p) => [p.unitId, p.price.amount, p.cost])).toEqual([
      [mcz, '320.00', { perDose: '100.0000', uncostedDoses: 0, grossMarginPercent: 68.8 }],
      [rec, '300.00', { perDose: '100.0000', uncostedDoses: 0, grossMarginPercent: 66.7 }],
    ]);

    // Aplicador: vê o estoque, não vê preço nem custo.
    const papel = (await systemRoleIds(owner, net.tenantId)).vaccinator;
    const aplicador = (await createUser(t, admin, { memberships: [{ roleId: papel, unitId: mcz }] }, { login: true }))
      .browser!;
    const lista = await vacinas(aplicador, GESTAO);
    expect(lista.sources.prices).toBe('restricted');
    expect(lista.items.find((v) => v.id === acwy)!.price).toEqual({
      state: 'restricted',
      amount: null,
      source: null,
      validFrom: null,
    });
    expect(CatalogCommercialSchema.parse((await ficha(aplicador, '/commercial')).body).prices).toEqual([]);
  });

  it('o preço do contrato vale só para a unidade e o contrato em vigor', async () => {
    const empresa = await admin.post(
      '/client-companies',
      { cnpj: '91734526000150', corporateName: 'Empresa Cliente Fictícia Ltda' },
      chave(),
    );
    expectStatus(empresa, 201);
    const contrato = await admin.post(
      '/company-contracts',
      {
        companyId: (empresa.body as { id: string }).id,
        unitId: mcz,
        startsOn: addDays(hoje, -30),
        paymentTermDays: 30,
        prices: [{ itemKind: 'vaccine', itemId: acwy, price: '250.00' }],
      },
      chave(),
    );
    expectStatus(contrato, 201);
    const { id, version } = contrato.body as { id: string; version: number };
    // Rascunho ainda não vale.
    expectProblem(await admin.get(`/catalog/vaccines?unitId=${mcz}&contractId=${id}`), 400, 'validation_failed');
    expectStatus(await admin.post(`/company-contracts/${id}/activate`, { version }, chave()), 200);
    const page = await vacinas(admin, `&contractId=${id}&price=set`);
    expect(page.items.map((v) => [v.name, v.price.amount, v.price.source])).toEqual([
      ['Meningocócica ACWY', '250.00', 'contract'],
    ]);
    expectProblem(await admin.get(`/catalog/vaccines?unitId=${rec}&contractId=${id}`), 400, 'validation_failed');
    const abaComercial = async (modo = '') =>
      CatalogCommercialSchema.parse(
        (await admin.get(`/catalog/vaccines/${acwy}/commercial?unitId=${mcz}${modo}`)).body,
      );
    // A empresa e o preço combinado não aparecem no Atendimento, nem para quem pode ver contratos.
    expect(await abaComercial()).toMatchObject({ contracts: null, sources: { contracts: 'restricted' } });
    const comercial = await abaComercial(GESTAO);
    expect(comercial.contracts).toHaveLength(1);
    expect(comercial.contracts![0]).toMatchObject({
      id,
      amount: '250.00',
      companyName: 'Empresa Cliente Fictícia Ltda',
    });
  });

  it('a comparação põe de 2 a 4 itens lado a lado, sem custo para nenhum perfil', async () => {
    const comparar = (nav: TestBrowser, itens: string) => nav.get(`/catalog/compare?unitId=${mcz}&${itens}`);
    const res = await comparar(admin, `products=${alfa},${beta}&vaccines=${pneumo},${rota}`);
    expectStatus(res, 200);
    const c = CatalogCompareSchema.parse(res.body);
    expect(c.columns.map((x) => x.product?.tradeName ?? x.vaccine.name)).toEqual([
      'Alfa',
      'Beta',
      'Pneumocócica 20-valente',
    ]);
    // A desativada não entra, e a tela é avisada.
    expect(c.missing).toBe(1);
    expect(c.columns[0]!.units.find((u) => u.unitId === mcz)).toMatchObject({
      availability: { doses: 12 },
      price: { amount: '320.00' },
    });
    expect(JSON.stringify(c)).not.toMatch(/cost|margin|"record"|ncm|sipni/i);
    expectProblem(await comparar(recepcao, `products=${alfa}`), 400, 'validation_failed');
    expectProblem(
      await comparar(recepcao, `products=${alfa},${beta}&vaccines=${pneumo},${febre},${acwy}`),
      400,
      'validation_failed',
    );
  });

  it('as integrações dizem o código que vale, o que falta e nada de paciente; o parecido só avisa', async () => {
    const i = CatalogIntegrationsSchema.parse(
      (await admin.get(`/catalog/vaccines/${acwy}/integrations?unitId=${mcz}`)).body,
    );
    expect(i.sipni?.code).toBe('74');
    expect(i.products.map((p) => [p.tradeName, p.sipni?.inherited, p.manufacturer?.code ?? null])).toEqual([
      ['Alfa', true, '27880'],
      ['Beta', true, null],
    ]);
    expect(i.issues).toEqual([
      expect.objectContaining({ code: 'manufacturer_missing', productId: beta, productName: 'Beta' }),
    ]);
    expect(i.deliveries).toEqual({
      counts: { pending: 0, processing: 0, confirmed: 0, error: 0, skipped: 0 },
      lastConfirmedAt: null,
      lastError: null,
    });
    const parecidos = CatalogSimilarSchema.parse(
      (await admin.get(`/catalog/similar?name=${encodeURIComponent('meningococica  acwy')}`)).body,
    );
    expect(parecidos.items).toEqual([expect.objectContaining({ id: acwy, reason: 'same_name' })]);
  });

  it('o histórico junta cadastro e preço, e some com o preço de quem não pode ver', async () => {
    expectStatus(
      await admin.patch(`/vaccines/${acwy}`, { version: 1, immunizerType: 'vaccine', abbreviation: 'ACWY' }),
      200,
    );
    const ler = async (nav: TestBrowser, extra = '') => {
      const res = await nav.get(`/catalog/vaccines/${acwy}/history${extra}`);
      expectStatus(res, 200);
      return CatalogHistoryPageSchema.parse(res.body);
    };
    const { items } = await ler(admin, '?limit=50');
    expect(items[0]!.action).toBe('vaccine.updated');
    expect(items[0]!.actorName).toBeTruthy();
    expect(items[0]!.changes).toEqual(
      expect.arrayContaining([
        { field: 'immunizerType', before: null, after: 'vaccine' },
        { field: 'abbreviation', before: 'MenACWY', after: 'ACWY' },
      ]),
    );
    const acoes = items.map((e) => e.action);
    expect(acoes.filter((a) => a === 'sale_price.created')).toHaveLength(2);
    expect(acoes.filter((a) => a === 'vaccine_product.created')).toHaveLength(2);
    // Página a página dá a mesma lista.
    const vistos: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof ler>> = await ler(
        admin,
        `?limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      vistos.push(...page.items.map((e) => e.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(vistos).toEqual(items.map((e) => e.id));

    // Quem só cadastra (rede, sem ver preço): o cadastro sim, o preço não.
    const papel = await admin.post('/roles', {
      name: 'Só catálogo',
      scope: 'network',
      permissions: ['stock.read', 'stock.catalog.manage'],
    });
    expectStatus(papel, 201);
    const catalogador = (
      await createUser(
        t,
        admin,
        { memberships: [{ roleId: (papel.body as { id: string }).id, unitId: null }] },
        { login: true },
      )
    ).browser!;
    const semPreco = (await ler(catalogador, '?limit=50')).items.map((e) => e.action);
    expect(semPreco).toContain('vaccine.updated');
    expect(semPreco).not.toContain('sale_price.created');
    // E o rascunho clínico só aparece para quem escreve ou publica.
    const clinica = async (nav: TestBrowser) =>
      CatalogClinicalSchema.parse((await nav.get(`/catalog/vaccines/${acwy}/clinical?unitId=${mcz}${GESTAO}`)).body);
    expect((await clinica(catalogador)).open).toEqual([]);
    expect((await clinica(gerente)).open).toBeNull();
  });

  it('pacotes: só os ativos com a vacina na versão atual', async () => {
    const pacote = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote fictício', items: [{ vaccineId: acwy, doses: 2, intervalDays: 30 }] },
      chave(),
    );
    expectStatus(pacote, 201);
    const ler = async () =>
      CatalogCommercialSchema.parse((await admin.get(`/catalog/vaccines/${acwy}/commercial?unitId=${mcz}`)).body)
        .packages;
    expect(await ler()).toEqual([{ id: (pacote.body as { id: string }).id, name: 'Pacote fictício', doses: 2 }]);
    await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccinePackage.updateMany({ data: { status: 'inactive', version: { increment: 1 } } }),
    );
    expect(await ler()).toEqual([]);
  });
});
