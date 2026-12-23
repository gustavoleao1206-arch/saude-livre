import {
  addDays,
  ApplicationOptionsSchema,
  type DoseEntitlement,
  DoseEntitlementPageSchema,
  FiscalDocumentPageSchema,
  FiscalDocumentSchema,
  FiscalPreviewSchema,
  FiscalSaleNotesSchema,
  FiscalSettingsSchema,
  SaleRequestSchema,
  SalesDeskPageSchema,
  SaleSchema,
  VaccinePackageDetailSchema,
  VaccineSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FISCAL_PROVIDER, type FiscalProvider } from '../../src/modules/fiscal/fiscal-provider.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';
import { receberLote } from '../appointments/support.js';

/** ADR-0055 §4: a nota do pacote no pagamento ou em cada dose aplicada, por CNPJ (emissor simulado, sl_test). */
describe('fiscal: momento da nota do pacote (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let cnpj: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  let pacote: string;
  let servico: string;
  let versao = 0;

  const db = <T>(fn: Parameters<typeof inTenant<T>>[2]): Promise<T> => inTenant(owner, net.tenantId, fn);
  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const emitir = () => t.app.get(FiscalQueueService).runOnce();

  /** Pacote de R$ 333,33 em 3 doses da mesma vacina; serviço de R$ 40,00. */
  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    versao = 0;
    t = await createTestApp({ env: { SALES_DESK_UNITS: '*' } });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    unidade = net.manager.unitIds[0]!;
    cnpj = (await db((tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))).legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'al' },
      }),
      200,
    );
    const vacina = VaccineSchema.parse((await admin.get(`/vaccines/${sup.vacinaId}`)).body);
    expectStatus(
      await admin.patch(`/vaccines/${sup.vacinaId}`, { version: vacina.version, cardGroup: 'influenza' }),
      200,
    );
    const criado = await admin.post(
      '/vaccine-packages',
      { name: 'Pacote das notas', items: [{ vaccineId: sup.vacinaId, doses: 3 }] },
      chave(),
    );
    expectStatus(criado, 201);
    pacote = VaccinePackageDetailSchema.parse(criado.body).id;
    servico = com.servicoId;
    for (const preco of [
      { itemKind: 'package', itemId: pacote, price: '333.33' },
      { itemKind: 'service', itemId: servico, price: '40.00' },
    ]) {
      expectStatus(await admin.post('/sale-prices', { ...preco, unitId: null }, chave()), 201);
    }
    const termo = await admin.post('/package-terms', { body: 'Termo de adesão ao pacote de vacinação (teste).' });
    expectStatus(await admin.post(`/package-terms/${(termo.body as { id: string }).id}/publish`), 200);
  });
  afterEach(async () => {
    expectNoInternalFields([...admin.responses, ...gerente.responses]);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const configurar = async (packageNoteTiming?: 'payment' | 'application', extra: object = {}) => {
    const res = await admin.put(`/fiscal/settings/${cnpj}`, {
      version: versao,
      enabled: true,
      municipalRegistration: '123456',
      municipalityCode: '2704302',
      taxRegime: 'lucro_real',
      serviceCode: '040301',
      serviceDescription: 'Aplicação de vacina',
      issRate: '2.00',
      establishment: packageNoteTiming ? { packageNoteTiming } : {},
      ...extra,
    });
    expectStatus(res, 200);
    const lida = FiscalSettingsSchema.parse(res.body);
    versao = lida.version;
    return lida;
  };
  const vender = async (itens: object[]) => {
    const rascunho = await admin.post(
      '/sales',
      { unitId: unidade, payerPersonId: familia.maeId, items: itens },
      naUnidade(),
    );
    expectStatus(rascunho, 201);
    const v = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${v.id}/confirm`, { version: v.version }, naUnidade()), 200);
    return lerVenda(v.id);
  };
  const lerVenda = async (id: string) => {
    const res = await admin.get(`/sales/${id}`, naUnidade());
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  const pagar = async (id: string) => {
    const { total } = await lerVenda(id);
    expectStatus(
      await admin.post(`/sales/${id}/payments`, { method: 'cash', amount: total, tendered: total }, naUnidade()),
      201,
    );
  };
  const outroPaciente = async () => (await semearFamilia(admin, 'B', t.clock.now())).filhoId;
  const pacotePago = async (comServico = false, beneficiario = familia.filhoId) => {
    const v = await vender([
      { itemKind: 'package', itemId: pacote, beneficiaryPersonId: beneficiario, quantity: 1 },
      ...(comServico ? [{ itemKind: 'service', itemId: servico, quantity: 1 }] : []),
    ]);
    await pagar(v.id);
    return lerVenda(v.id);
  };
  const doses = async (saleId: string): Promise<DoseEntitlement[]> => {
    const res = await admin.get(`/dose-entitlements?unitId=${unidade}&saleId=${saleId}`, naUnidade());
    expectStatus(res, 200);
    return DoseEntitlementPageSchema.parse(res.body).items.sort((a, b) => a.doseIndex - b.doseIndex);
  };
  /** A gerente aplica; a administradora estorna (quem aplicou não estorna). */
  const aplicar = async (entitlementId: string): Promise<string> => {
    const opt = await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${entitlementId}`);
    expectStatus(opt, 200);
    const o = ApplicationOptionsSchema.parse(opt.body);
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId,
        lotId: o.lots[0]!.lotId,
        dose: 'D1',
        route: 'intramuscular',
        site: 'left_vastus_lateralis',
        screeningVersion: o.screening.version,
        screening: o.screening.questions.map((q) => ({
          questionId: q.id,
          answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
        })),
        guardianId: familia.maeId,
      },
      chave(),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };
  const estornar = async (id: string) =>
    expectStatus(
      await admin.post(`/applications/${id}/reversal`, { reason: 'Registro na pessoa errada' }, chave()),
      200,
    );
  const notasDe = async (saleId: string) => {
    const res = await admin.get(`/fiscal/documents?unitId=${unidade}&saleId=${saleId}&limit=100`);
    expectStatus(res, 200);
    return FiscalDocumentPageSchema.parse(res.body).items;
  };
  const resumo = async (saleId: string, quem = admin) => {
    const res = await quem.get(`/fiscal/sales/${saleId}/notes`, naUnidade());
    expectStatus(res, 200);
    return FiscalSaleNotesSchema.parse(res.body);
  };
  const central = async (saleId: string) => {
    const res = await admin.post('/sales-desk/query', { unitId: unidade, saleId }, naUnidade());
    expectStatus(res, 200);
    const { state, attention } = SalesDeskPageSchema.parse(res.body).rows[0]!.fiscal!;
    return { state, attention };
  };
  const cancelar = async (saleId: string, entitlementIds: string[], amount: string) => {
    const v = await lerVenda(saleId);
    const item = v.items.find((i) => i.itemKind === 'package')!;
    const pedido = await admin.post(
      `/sales/${saleId}/requests`,
      {
        kind: 'cancellation',
        version: v.version,
        items: [{ itemId: item.id, quantity: entitlementIds.length, entitlementIds }],
        refundPlan: [{ paymentId: v.payments[0]!.id, method: 'cash', amount }],
        reason: 'Desistiu do restante do pacote',
      },
      naUnidade(),
    );
    expectStatus(pedido, 201);
    const { id, saleVersion } = SaleRequestSchema.parse(pedido.body);
    expectStatus(await gerente.post(`/sale-requests/${id}/approve`, { saleVersion }, naUnidade()), 200);
  };

  it('no pagamento (padrão): uma nota da venda inteira, e a dose aplicada não gera outra', async () => {
    expect((await configurar()).establishment?.packageNoteTiming).toBe('payment');
    const v = await pacotePago(true);
    await emitir();
    await aplicar((await doses(v.id))[0]!.id);
    await emitir();
    const notas = await notasDe(v.id);
    expect(notas.map((n) => [n.status, n.amount, n.dose, n.review])).toEqual([['authorized', '373.33', null, null]]);
    expect(await resumo(v.id)).toMatchObject({
      timing: 'payment',
      note: { amount: '373.33', missing: false, document: { id: notas[0]!.id } },
      doses: [],
    });
    const dose = await admin.post(
      '/fiscal/documents',
      { saleId: v.id, entitlementId: (await doses(v.id))[0]!.id },
      chave(),
    );
    expectProblem(dose, 400, 'validation_failed');
  });

  it('em cada dose: o serviço sai no pagamento e cada dose aplicada tem a nota dela; o CNPJ muda e a venda não', async () => {
    expect((await configurar('application')).establishment?.packageNoteTiming).toBe('application');
    const v = await pacotePago(true);
    expect((await notasDe(v.id)).map((n) => [n.status, n.amount, n.dose])).toEqual([['queued', '40.00', null]]);
    // A escolha muda para as próximas vendas; a quitada segue como nasceu. Sem o campo, a configuração é mantida.
    await configurar('payment');
    expect((await configurar()).establishment?.packageNoteTiming).toBe('payment');
    const direitos = await doses(v.id);
    await aplicar(direitos[0]!.id);
    await aplicar(direitos[1]!.id);
    await emitir();
    const partes = direitos.slice(0, 2).map((d) => d.package!.allocatedAmount);
    const notas = await notasDe(v.id);
    expect(notas.map((n) => [n.status, n.amount, n.dose?.entitlementId ?? null]).sort()).toEqual(
      [
        ['authorized', '40.00', null],
        ['authorized', partes[0], direitos[0]!.id],
        ['authorized', partes[1], direitos[1]!.id],
      ].sort(),
    );
    // A descrição é só da dose, com o lote; o retrato guarda a aplicação.
    const daDose = notas.find((n) => n.dose?.entitlementId === direitos[0]!.id)!;
    const conteudo = await admin.get(`/fiscal/documents/${daDose.id}/content`);
    expectStatus(conteudo, 200);
    const retrato = (conteudo.body as { snapshot: { lines: { applied: boolean; lotNumber: string; total: string }[] } })
      .snapshot;
    expect(retrato.lines).toHaveLength(1);
    expect(retrato.lines[0]).toMatchObject({ applied: true, total: partes[0] });
    expect(await resumo(v.id)).toMatchObject({
      timing: 'application',
      note: { amount: '40.00', missing: false, review: null },
      doses: [{ missing: false }, { missing: false }],
      waitingDoses: 1,
    });
    expect((await central(v.id)).attention).toBe(false);
    // A gerente vê; a soma das três notas fecha com o que já foi prestado.
    expect((await resumo(v.id, gerente)).doses.map((d) => d.amount)).toEqual(partes);
  });

  it('só pacote: nada na quitação; estornada antes de emitir a nota não sai, e volta na nova aplicação', async () => {
    await configurar('application');
    const v = await pacotePago();
    expect(await notasDe(v.id)).toEqual([]);
    expect(await resumo(v.id)).toMatchObject({ timing: 'application', note: null, doses: [], waitingDoses: 3 });
    expect(await central(v.id)).toEqual({ state: 'waiting', attention: false });
    const avulsa = await admin.post('/fiscal/documents', { saleId: v.id }, chave());
    expectProblem(avulsa, 400, 'validation_failed');

    const [d] = await doses(v.id);
    const cedo = await admin.post('/fiscal/documents', { saleId: v.id, entitlementId: d!.id }, chave());
    expectProblem(cedo, 400, 'validation_failed');
    const a = await aplicar(d!.id);
    await estornar(a);
    await emitir();
    const [nota] = await notasDe(v.id);
    expect(nota).toMatchObject({
      status: 'rejected',
      rejection: { code: 'DOSE-ESTORNADA' },
      dose: { appliedOn: null },
    });
    expect(await central(v.id)).toEqual({ state: 'waiting', attention: false });
    expectProblem(await admin.post(`/fiscal/documents/${nota!.id}/retry`, {}, chave()), 409, 'fiscal.invalid_status');
    // Aplicada de novo: a mesma nota volta à fila e sai.
    await aplicar(d!.id);
    expect((await notasDe(v.id)).map((n) => [n.id, n.status, n.rejection])).toEqual([[nota!.id, 'queued', null]]);
    await emitir();
    expect((await notasDe(v.id)).map((n) => [n.id, n.status, n.review])).toEqual([[nota!.id, 'authorized', null]]);
  });

  it('estornada depois de emitir: a nota não é cancelada sozinha e aparece para conferir; nova aplicação não repete a nota', async () => {
    await configurar('application');
    const v = await pacotePago();
    const [d] = await doses(v.id);
    const a = await aplicar(d!.id);
    await emitir();
    await estornar(a);
    let [nota] = await notasDe(v.id);
    expect(nota).toMatchObject({ status: 'authorized', review: 'dose_reversed' });
    expect(await central(v.id)).toEqual({ state: 'amount_review', attention: true });
    expect((await resumo(v.id)).doses).toMatchObject([{ appliedOn: null, review: 'dose_reversed', missing: false }]);
    await aplicar(d!.id);
    [nota] = await notasDe(v.id);
    expect(await notasDe(v.id)).toHaveLength(1);
    expect(nota).toMatchObject({ status: 'authorized', review: 'application_changed' });
    expect((await central(v.id)).attention).toBe(true);
    // Cancelada pelo fiscal, a dose fica sem nota e vai para a fila à mão.
    expectStatus(
      await admin.post(
        `/fiscal/documents/${nota!.id}/cancel`,
        { reason: 'Aplicação registrada de novo em outro lote' },
        chave(),
      ),
      200,
    );
    expect((await resumo(v.id)).doses).toMatchObject([{ document: null, missing: true }]);
    const nova = await admin.post('/fiscal/documents', { saleId: v.id, entitlementId: d!.id }, chave());
    expectStatus(nova, 201);
    expect(FiscalDocumentSchema.parse(nova.body)).toMatchObject({ status: 'queued', dose: { entitlementId: d!.id } });
    expectProblem(
      await admin.post('/fiscal/documents', { saleId: v.id, entitlementId: d!.id }, chave()),
      409,
      'fiscal.document_exists',
    );
    await emitir();
    expect((await notasDe(v.id)).map((n) => [n.status, n.review]).sort()).toEqual([
      ['authorized', null],
      ['cancelled', null],
    ]);
  });

  it('ADR-0068: corrigir o que a nota não diz não pede conferência; trocar o lote pede', async () => {
    await configurar('application');
    const v = await pacotePago();
    const [d] = await doses(v.id);
    const a = await aplicar(d!.id);
    await emitir();
    const certo = await receberLote(admin, sup, unidade, {
      lote: 'NOTACERTA',
      validade: addDays(t.clock.now().toISOString().slice(0, 10), 900),
      doses: 2,
      hoje: t.clock.now().toISOString().slice(0, 10),
    });
    const corrigir = async (id: string, over: object) => {
      const atual = await db((tx) => tx.vaccineApplication.findUniqueOrThrow({ where: { id } }));
      const res = await admin.post(
        `/applications/${id}/rectification`,
        {
          lotId: atual.lotId,
          dose: atual.dose,
          site: atual.site,
          appliedAt: atual.appliedAt.toISOString(),
          reason: 'O registro conferido estava diferente',
          ...over,
        },
        chave(),
      );
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const conferencia = async () => (await notasDe(v.id)).map((n) => [n.status, n.review]);
    const b = await corrigir(a, { site: 'right_vastus_lateralis' });
    expect(await conferencia()).toEqual([['authorized', null]]);
    const segunda = await corrigir(b, { dose: 'D2' });
    expect(await conferencia()).toEqual([['authorized', null]]);
    expect((await central(v.id)).attention).toBe(false);
    expect((await resumo(v.id)).doses).toMatchObject([{ review: null, missing: false }]);
    // A nota diz o lote: trocado, alguém confere.
    await corrigir(segunda, { lotId: certo });
    expect(await conferencia()).toEqual([['authorized', 'application_changed']]);
  });

  /** O emissor falha uma vez: a nota já tem o retrato gravado e volta para a fila. */
  const falharUmaVez = async () => {
    const emissor = vi
      .spyOn(t.app.get<FiscalProvider>(FISCAL_PROVIDER), 'emit')
      .mockResolvedValueOnce({ ok: false, retryable: true, code: 'indisponivel', message: 'Tente de novo' });
    expect(await emitir()).toMatchObject({ postponed: 1, authorized: 0 });
    emissor.mockRestore();
  };

  it('estornada entre uma tentativa e outra: o retrato já gravado não é emitido', async () => {
    await configurar('application');
    const v = await pacotePago();
    const [d] = await doses(v.id);
    const a = await aplicar(d!.id);
    await falharUmaVez();
    await estornar(a);
    t.clock.advance(2 * 60_000);
    expect(await emitir()).toMatchObject({ authorized: 0, rejected: 1 });
    const [nota] = await notasDe(v.id);
    expect(nota).toMatchObject({ status: 'rejected', rejection: { code: 'DOSE-ESTORNADA' } });
    // Aplicada de novo, a nota sai com outro retrato, o da aplicação que vale.
    await aplicar(d!.id);
    expect(await emitir()).toMatchObject({ authorized: 1 });
    expect((await notasDe(v.id)).map((n) => [n.id, n.status, n.review])).toEqual([[nota!.id, 'authorized', null]]);
  });

  it('o valor muda entre uma tentativa e outra: a nota é recusada, e o reenvio sai com o valor de agora', async () => {
    await configurar('application');
    const v = await pacotePago();
    const ds = await doses(v.id);
    await aplicar(ds[0]!.id);
    await falharUmaVez();
    await cancelar(v.id, [ds[2]!.id], '33.33');
    t.clock.advance(2 * 60_000);
    expect(await emitir()).toMatchObject({ authorized: 0, rejected: 1 });
    const [nota] = await notasDe(v.id);
    expect(nota).toMatchObject({ status: 'rejected', rejection: { code: 'NOTA-DESATUALIZADA' } });
    expectStatus(await admin.post(`/fiscal/documents/${nota!.id}/retry`, {}, chave()), 200);
    expect(await emitir()).toMatchObject({ authorized: 1 });
    expect(await notasDe(v.id)).toMatchObject([{ status: 'authorized', amount: '150.00', review: null }]);
  });

  it('cancelamento que muda o valor da dose: a emitida aparece como "valor mudou"; a da fila é recusada e o reenvio usa o valor atual', async () => {
    await configurar('application');
    const v = await pacotePago();
    const ds = await doses(v.id);
    await aplicar(ds[0]!.id);
    await emitir();
    await aplicar(ds[1]!.id);
    // Sem o desconto do pacote, as duas aplicadas valem o avulso (R$ 150,00 cada).
    await cancelar(v.id, [ds[2]!.id], '33.33');
    await emitir();
    const atual = await resumo(v.id);
    expect(atual.doses.map((d) => d.amount)).toEqual(['150.00', '150.00']);
    const notas = await notasDe(v.id);
    const primeira = notas.find((n) => n.dose?.entitlementId === ds[0]!.id)!;
    const segunda = notas.find((n) => n.dose?.entitlementId === ds[1]!.id)!;
    expect(primeira).toMatchObject({ status: 'authorized', review: 'amount_changed' });
    expect(segunda.status).toBe('rejected');
    expect(await central(v.id)).toMatchObject({ attention: true });
    const reenviada = await admin.post(`/fiscal/documents/${segunda.id}/retry`, {}, chave());
    expectStatus(reenviada, 200);
    const valor = atual.doses.find((d) => d.entitlementId === ds[1]!.id)!.amount;
    expect(FiscalDocumentSchema.parse(reenviada.body)).toMatchObject({ status: 'queued', amount: valor });
    await emitir();
    expect((await notasDe(v.id)).find((n) => n.id === segunda.id)).toMatchObject({
      status: 'authorized',
      amount: valor,
      review: null,
    });
  });

  it('prévia: da venda, da dose aplicada e o motivo quando não há nota; emissão desligada não impede a vacinação', async () => {
    const previa = async (corpo: object) => {
      const res = await admin.post('/fiscal/previews', corpo, naUnidade());
      expectStatus(res, 200);
      return FiscalPreviewSchema.parse(res.body);
    };
    await configurar('application', { enabled: false });
    const v = await pacotePago(true);
    const [d] = await doses(v.id);
    expect((await previa({ saleId: v.id })).totals.total).toBe('40.00');
    expect((await previa({ saleId: v.id, entitlementId: d!.id })).issues.map((i) => i.code)).toContain(
      'dose_not_applied',
    );
    await aplicar(d!.id);
    expect(await notasDe(v.id)).toEqual([]);
    expect((await resumo(v.id)).doses).toMatchObject([{ missing: true, document: null }]);
    await configurar('application');
    const pronta = await previa({ saleId: v.id, entitlementId: d!.id });
    expect(pronta).toMatchObject({ canEmit: true, totals: { total: d!.package!.allocatedAmount } });
    expect(pronta.lines).toHaveLength(1);
    expect(await central(v.id)).toEqual({ state: 'review', attention: true });
    const so = await pacotePago(false, await outroPaciente());
    expect(await previa({ saleId: so.id })).toMatchObject({
      canEmit: false,
      issues: expect.arrayContaining([expect.objectContaining({ code: 'package_by_dose', level: 'error' })]) as unknown,
    });
  });

  it('a guarda do banco: a nota por dose é de uma dose de pacote da própria venda, e nem a dose nem o valor mudam', async () => {
    await configurar('application');
    const v = await pacotePago();
    const outra = await pacotePago(false, await outroPaciente());
    const [d] = await doses(v.id);
    await aplicar(d!.id);
    const [nota] = await notasDe(v.id);
    const app = async (sql: string, ...args: unknown[]) =>
      t.app
        .get((await import('../../src/core/tenancy/tenant-db.service.js')).TenantDb)
        .runAs({ tenantId: net.tenantId, userId: net.admin.id }, (tx) => tx.$executeRawUnsafe(sql, ...args));
    await expect(app('UPDATE fiscal_documents SET amount = amount + 1 WHERE id = $1::uuid', nota!.id)).rejects.toThrow(
      /fiscal_document_immutable/,
    );
    await expect(
      app(
        `INSERT INTO fiscal_documents (tenant_id, sale_id, entitlement_id, unit_id, legal_entity_id, taker_kind,
           taker_person_id, taker_name, amount, iss_rate, iss_amount, cbs_rate, cbs_amount, ibs_rate, ibs_amount, service_code)
         SELECT tenant_id, $2::uuid, entitlement_id, unit_id, legal_entity_id, taker_kind, taker_person_id, taker_name, amount,
           iss_rate, iss_amount, cbs_rate, cbs_amount, ibs_rate, ibs_amount, service_code
           FROM fiscal_documents WHERE id = $1::uuid`,
        nota!.id,
        outra.id,
      ),
    ).rejects.toThrow(/fiscal_document_context/);
    // A escolha gravada na venda não muda por fora.
    await db(
      (tx) =>
        tx.$executeRaw`UPDATE sales SET package_note_timing = 'payment', version = version + 1 WHERE id = ${v.id}::uuid`,
    );
    expect((await resumo(v.id)).timing).toBe('application');
  });
});
