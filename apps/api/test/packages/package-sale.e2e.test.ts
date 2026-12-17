import {
  DoseEntitlementPageSchema,
  PackageOfferBookSchema,
  localDateTimeOf,
  SaleCurrentPriceListSchema,
  SaleRequestPageSchema,
  SaleSchema,
  VaccinePackageDetailSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient, dbError } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos } from '../support/supplies.js';

/** M09 Pacotes, C-19a (ADR-0016): o pacote na tabela de preços, na venda a pessoa e na aplicação (sl_test). */
describe('Pacotes: preço, venda e aplicação paga (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let gripe: string;
  let hpv: string;
  let pacote: string;

  const na = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const vacina = async (name: string, cardGroup: string) => {
    const res = await admin.post('/vaccines', { name, route: 'intramuscular', cardGroup }, chave());
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const preco = async (itemKind: string, itemId: string, price: string) =>
    expectStatus(await admin.post('/sale-prices', { itemKind, itemId, unitId: null, price }, chave()), 201);
  const itemPacote = (itemId = pacote) => ({
    itemKind: 'package',
    itemId,
    beneficiaryPersonId: familia.filhoId,
    quantity: 1,
  });
  const rascunho = (items: object[]) =>
    admin.post('/sales', { unitId: unidade, payerPersonId: familia.maeId, items }, na());
  const termo = async () => {
    const draft = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(draft, 201);
    expectStatus(await admin.post(`/package-terms/${(draft.body as { id: string }).id}/publish`), 200);
  };

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unidade = net.manager.unitIds[0]!;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    gripe = await vacina('Influenza tetravalente', 'influenza');
    hpv = await vacina('HPV nonavalente', 'hpv');
    const criado = await admin.post(
      '/vaccine-packages',
      {
        name: 'Pacote 1º ano',
        items: [
          { vaccineId: gripe, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
      },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    await preco('vaccine', gripe, '150.00');
    await preco('vaccine', hpv, '89.90');
    await preco('package', pacote, '333.33');
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('vende o pacote: termo, preço avulso, versão gravada, rateio no centavo e a 1ª dose só com o pacote pago', async () => {
    // O preço do pacote entra na lista de preços vigentes da unidade.
    const precos = SaleCurrentPriceListSchema.parse((await admin.get(`/sale-prices/current?unitId=${unidade}`)).body);
    expect(precos.items.find((p) => p.itemId === pacote)).toMatchObject({
      itemKind: 'package',
      itemName: 'Pacote 1º ano',
      price: '333.33',
    });

    // Sem termo publicado, o pacote não é vendido (P9).
    expectProblem(await rascunho([itemPacote()]), 422, 'package.term_missing');
    await termo();

    // O pacote é um por item, sem "quando aplicar", e só na venda a pessoa.
    expectStatus(await rascunho([{ ...itemPacote(), quantity: 2 }]), 400);
    expectStatus(await rascunho([{ ...itemPacote(), intent: 'scheduled' }]), 400);

    // Uma vacina sem preço avulso impede a venda (a devolução do P4 depende dele).
    const semPreco = await vacina('Meningo B', 'meningo_b');
    const outro = VaccinePackageDetailSchema.parse(
      (
        await admin.post(
          '/vaccine-packages',
          { name: 'Pacote sem preço', items: [{ vaccineId: semPreco, doses: 1 }] },
          chave(),
        )
      ).body,
    );
    await preco('package', outro.id, '100.00');
    expectProblem(await rascunho([itemPacote(outro.id)]), 422, 'package.vaccine_without_price');

    // Rascunho: a versão da composição e a do termo ficam no item.
    const res = await rascunho([itemPacote()]);
    expectStatus(res, 201);
    let venda = SaleSchema.parse(res.body);
    expect(venda.items[0]).toMatchObject({
      itemKind: 'package',
      itemId: pacote,
      itemName: 'Pacote 1º ano',
      quantity: 1,
      intent: null,
      listPrice: '333.33',
      total: '333.33',
      package: { versionNumber: 1, termVersion: 1 },
    });

    // A composição mudou depois do rascunho: a confirmação pede o rascunho de novo.
    const atual = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: atual.version,
        items: [
          { vaccineId: gripe, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
          { vaccineId: semPreco, doses: 1 },
        ],
      }),
      200,
    );
    expectProblem(
      await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, na()),
      409,
      'sale.price_changed',
    );
    // A versão 2 tem uma vacina sem preço; volta a composição anterior (versão 3).
    const comV2 = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.post(`/vaccine-packages/${pacote}/versions`, {
        version: comV2.version,
        items: [
          { vaccineId: gripe, doses: 2, intervalDays: 30 },
          { vaccineId: hpv, doses: 1 },
        ],
      }),
      200,
    );
    const regravado = await admin.patch(
      `/sales/${venda.id}`,
      { version: venda.version, payerPersonId: familia.maeId, items: [itemPacote()] },
      na(),
    );
    expectStatus(regravado, 200);
    venda = SaleSchema.parse(regravado.body);
    expect(venda.items[0]!.package).toMatchObject({ versionNumber: 3, termVersion: 1, warnings: [] });
    // Aviso sem bloquear: o filho está fora da faixa etária indicada (até 12 meses).
    const comV3 = VaccinePackageDetailSchema.parse((await admin.get(`/vaccine-packages/${pacote}`)).body);
    expectStatus(
      await admin.patch(`/vaccine-packages/${pacote}`, {
        version: comV3.version,
        name: comV3.name,
        ageFromMonths: 0,
        ageToMonths: 12,
      }),
      200,
    );
    venda = SaleSchema.parse((await admin.get(`/sales/${venda.id}`, na())).body);
    expect(venda.items[0]!.package!.warnings).toEqual(['age_out_of_range']);

    const confirmada = await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, na());
    expectStatus(confirmada, 200);
    venda = SaleSchema.parse(confirmada.body);

    // Uma dose por dose da composição, contada por vacina, com o preço avulso e o rateio que fecha no centavo.
    const doses = DoseEntitlementPageSchema.parse(
      (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${venda.id}`, na())).body,
    ).items.sort((a, b) => a.package!.position - b.package!.position || a.doseIndex - b.doseIndex);
    expect(
      doses.map((d) => [
        d.vaccineId,
        d.doseIndex,
        d.intent,
        d.package!.position,
        d.package!.vaccineDoses,
        d.package!.listPrice,
        d.package!.allocatedAmount,
      ]),
    ).toEqual([
      [gripe, 1, 'scheduled', 1, 2, '150.00', '128.24'],
      [gripe, 2, 'scheduled', 1, 2, '150.00', '128.24'],
      [hpv, 1, 'scheduled', 2, 1, '89.90', '76.85'],
    ]);
    expect(doses.every((d) => d.package!.packageName === 'Pacote 1º ano')).toBe(true);

    // P2: a primeira dose só é aplicada com o pacote pago.
    const opcoes = (id: string) => admin.get(`/applications/options?unitId=${unidade}&entitlementId=${id}`, na());
    expectProblem(await opcoes(doses[0]!.id), 422, 'application.package_not_paid');

    // O cancelamento do pacote pede as doses que saem (C-19b, P4).
    const cancelamento = await admin.post(
      `/sales/${venda.id}/requests`,
      {
        kind: 'cancellation',
        version: venda.version,
        items: [{ itemId: venda.items[0]!.id, quantity: 1 }],
        refundPlan: [],
        reason: 'Teste',
      },
      na(),
    );
    expect(expectProblem(cancelamento, 400, 'validation_failed').errors?.[0]?.message).toBe(
      'Selecione as doses do pacote que saem',
    );

    // Pago no caixa da unidade: a dose passa a ter as opções de aplicação.
    const cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } })))
      .legalEntityId;
    const sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    const atualizada = SaleSchema.parse((await admin.get(`/sales/${venda.id}`, na())).body);
    expectStatus(
      await admin.post(`/sales/${venda.id}/payments`, { method: 'cash', amount: '333.33', tendered: '333.33' }, na()),
      201,
    );
    expect(SaleSchema.parse((await admin.get(`/sales/${venda.id}`, na())).body).paymentStatus).toBe('paid');
    expect(atualizada.paymentStatus).toBe('unpaid');
    expectStatus(await opcoes(doses[0]!.id), 200);
  });

  it.each(['inativa', 'sem linha do cartão'])(
    'vacina %s ainda com preço impede nova venda e confirmação, sem mudar direitos já contratados',
    async (motivo) => {
      await termo();
      const nova = async () => SaleSchema.parse((await rascunho([itemPacote()])).body);
      const confirmar = (v: { id: string; version: number }) =>
        admin.post(`/sales/${v.id}/confirm`, { version: v.version }, na());
      const original = SaleSchema.parse((await confirmar(await nova())).body);
      const pendente = await nova();
      const direitos = async (id: string) =>
        DoseEntitlementPageSchema.parse(
          (await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${id}`, na())).body,
        ).items;
      const anteriores = await direitos(original.id);
      expect(anteriores).toHaveLength(3);
      const alteracao =
        motivo === 'inativa'
          ? await admin.post(`/vaccines/${hpv}/deactivate`, { version: 1 }, chave())
          : await admin.patch(`/vaccines/${hpv}`, { version: 1, cardGroup: null }, chave());
      expectStatus(alteracao, 200);

      const erro = expectProblem(await rascunho([itemPacote()]), 400, 'validation_failed');
      expect(erro.errors?.[0]?.path).toBe('items.0.itemId');
      expectProblem(await confirmar(pendente), 409, 'sale.price_changed');
      expect(await direitos(pendente.id)).toEqual([]);
      expect(await direitos(original.id)).toEqual(anteriores);
      expect(SaleSchema.parse((await admin.get(`/sales/${pendente.id}`, na())).body)).toMatchObject({
        status: 'draft',
        version: pendente.version,
        number: null,
      });
    },
  );

  it('a aprovação de desconto confere novamente a elegibilidade das vacinas do pacote', async () => {
    await termo();
    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    const criada = await recepcao.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [itemPacote()],
        saleDiscount: { kind: 'percent', value: '100.00' },
      },
      na(),
    );
    expectStatus(criada, 201);
    const venda = SaleSchema.parse(criada.body);
    const solicitada = await recepcao.post(`/sales/${venda.id}/confirm`, { version: venda.version }, na());
    expect(SaleSchema.parse(solicitada.body).status).toBe('awaiting_approval');
    const fila = await admin.get(`/sale-requests?unitId=${unidade}&status=pending`, na());
    const pedido = SaleRequestPageSchema.parse(fila.body).items.find((r) => r.saleId === venda.id)!;
    expectStatus(await admin.post(`/vaccines/${gripe}/deactivate`, { version: 1 }, chave()), 200);
    expectProblem(
      await admin.post(`/sale-requests/${pedido.id}/approve`, { saleVersion: pedido.saleVersion }, na()),
      409,
      'sale.price_changed',
    );
    expect(SaleSchema.parse((await admin.get(`/sales/${venda.id}`, na())).body)).toMatchObject({
      status: 'awaiting_approval',
      number: null,
      entitlements: { pending: 0 },
    });
    expectNoInternalFields(recepcao.responses);
  });

  it('preserva a oferta no rascunho e bloqueia alteração de preço, unidade, prazo e confirmação vencida', async () => {
    await termo();
    const book = PackageOfferBookSchema.parse(
      (await admin.get('/vaccine-packages/offers?unitId=' + unidade, na())).body,
    );
    const current = VaccinePackageDetailSchema.parse((await admin.get('/vaccine-packages/' + pacote)).body).current;
    const validFrom = book.packages.find((p) => p.id === pacote)!.validFrom!;
    const offer = {
      unitId: unidade,
      versionId: current.id,
      termId: book.termId!,
      validFrom,
      price: '333.33',
      expires: localDateTimeOf(t.clock.now(), 'America/Maceio').date,
    };
    for (const change of [
      { price: '330.00' },
      { termId: crypto.randomUUID() },
      { unitId: crypto.randomUUID() },
      { expires: '2001-01-01' },
    ]) {
      expectProblem(
        await rascunho([{ ...itemPacote(), packageQuote: { ...offer, ...change } }]),
        409,
        'sale.price_changed',
      );
    }
    const ok = SaleSchema.parse((await rascunho([{ ...itemPacote(), packageQuote: offer }])).body);
    expect(ok.items[0]!.packageQuote).toEqual(offer);
    expectProblem(
      await admin.patch(
        '/sales/' + ok.id,
        { version: ok.version, payerPersonId: familia.maeId, items: [itemPacote()] },
        na(),
      ),
      409,
      'sale.price_changed',
    );
    t.clock.advance(86400_000);
    admin = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(
      await admin.post('/sales/' + ok.id + '/confirm', { version: ok.version }, na()),
      409,
      'sale.price_changed',
    );
    expect(SaleSchema.parse((await admin.get('/sales/' + ok.id, na())).body)).toMatchObject({
      status: 'draft',
      number: null,
      entitlements: { pending: 0 },
    });
    const update = (expires: string | null) =>
      admin.patch(
        '/sales/' + ok.id,
        {
          version: ok.version,
          payerPersonId: familia.maeId,
          items: [{ ...itemPacote(), packageQuote: { ...offer, expires } }],
        },
        na(),
      );
    expectProblem(await update(null), 409, 'sale.price_changed');
    expectProblem(await update('2099-12-31'), 409, 'sale.price_changed');
    const today = localDateTimeOf(t.clock.now(), 'America/Maceio').date;
    const renewed = await update(today);
    expectStatus(renewed, 200);
    const saved = SaleSchema.parse(renewed.body);
    expect(saved).toMatchObject({
      id: ok.id,
      status: 'draft',
      payer: { personId: familia.maeId },
      items: [{ packageQuote: { expires: today } }],
    });
    expectStatus(await admin.post('/sales/' + ok.id + '/confirm', { version: saved.version }, na()), 200);
  });

  it('duas confirmações da mesma oferta para o mesmo paciente geram uma contratação mesmo com o balcão desligado', async () => {
    await termo();
    const book = PackageOfferBookSchema.parse(
      (await admin.get('/vaccine-packages/offers?unitId=' + unidade, na())).body,
    );
    const current = VaccinePackageDetailSchema.parse((await admin.get('/vaccine-packages/' + pacote)).body).current;
    const packageQuote = {
      unitId: unidade,
      versionId: current.id,
      termId: book.termId!,
      price: '333.33',
      validFrom: book.packages.find((p) => p.id === pacote)!.validFrom!,
      expires: null,
    };
    const first = SaleSchema.parse((await rascunho([{ ...itemPacote(), packageQuote }])).body);
    const second = SaleSchema.parse((await rascunho([{ ...itemPacote(), packageQuote }])).body);
    const reception = await signInWith(t, net.reception.email, net.reception.password);
    const answers = await Promise.all([
      admin.post('/sales/' + first.id + '/confirm', { version: first.version }, na()),
      reception.post('/sales/' + second.id + '/confirm', { version: second.version }, na()),
    ]);
    expect(answers.map((a) => a.status).sort()).toEqual([200, 400]);
    expect(
      expectProblem(
        answers.find((a) => a.status === 400)!,
        400,
        'validation_failed',
      ).errors?.[0]?.message,
    ).toMatch(/já tem um direito/);
    const read = async (id: string) => SaleSchema.parse((await admin.get('/sales/' + id, na())).body);
    const contracts = [await read(first.id), await read(second.id)];
    expect(contracts.map((s) => s.status).sort()).toEqual(['confirmed', 'draft']);
    expect(contracts.map((s) => s.entitlements.pending).sort()).toEqual([0, 3]);
    expect(contracts.every((s) => s.paidTotal === '0.00')).toBe(true);
    expectNoInternalFields(reception.responses);
  });

  it('banco: o rateio que não fecha com o total do item é recusado', async () => {
    await termo();
    const venda = SaleSchema.parse((await rascunho([itemPacote()])).body);
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, na()), 200);
    const item = venda.items[0]!;
    const erro = await dbError(
      inTenant(
        owner,
        net.tenantId,
        (tx) =>
          tx.$executeRaw`INSERT INTO dose_entitlements (tenant_id, sale_id, sale_item_id, vaccine_id, beneficiary_person_id,
            dose_index, intent, sold_unit_id, package_item_position, list_price, allocated_amount)
          VALUES (${net.tenantId}::uuid, ${venda.id}::uuid, ${item.id}::uuid, ${gripe}::uuid, ${familia.filhoId}::uuid,
            3, 'scheduled', ${unidade}::uuid, 1, 150.00, 1.00)`,
      ),
    );
    expect(erro).toMatch(/package_allocation_mismatch/);
    // Na venda à empresa, o pacote não entra (pago na venda, P2): o contrato só tem vacina e serviço.
    expectStatus(
      await admin.post(
        '/sales',
        { unitId: unidade, customerKind: 'company', contractId: venda.id, items: [itemPacote()] },
        na(),
      ),
      400,
    );
  });
});
