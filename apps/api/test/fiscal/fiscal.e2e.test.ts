import {
  FiscalDocumentPageSchema,
  FiscalDocumentSchema,
  FiscalPreviewSchema,
  FiscalSettingsListSchema,
  FiscalSettingsSchema,
  SaleRequestSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** M13 (ADR-0015): configuração por CNPJ, nota na venda paga, fila com o emissor simulado (sl_test). */
describe('fiscal: NFS-e na venda paga com o emissor simulado (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let cnpj: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unidade = net.manager.unitIds[0]!;
    cnpj = (await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } })))
      .legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const configuracao = (extra: object = {}) => ({
    version: 0,
    enabled: true,
    municipalRegistration: '123456',
    municipalityCode: '2704302',
    taxRegime: 'lucro_real',
    serviceCode: '040301',
    serviceDescription: 'Aplicação de vacina',
    issRate: '2.00',
    ...extra,
  });
  const ligar = async (extra: object = {}) => {
    const res = await admin.put(`/fiscal/settings/${cnpj}`, configuracao(extra));
    expectStatus(res, 200);
    return FiscalSettingsSchema.parse(res.body);
  };
  /** Venda paga em dinheiro no caixa aberto pelo `semearComercial` (R$ 150,00 por dose). */
  const vendaPaga = async (doses = 1) => {
    const total = `${String(150 * doses)}.00`;
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: doses,
            intent: 'immediate',
          },
        ],
      },
      naUnidade(),
    );
    expectStatus(rascunho, 201);
    const venda = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
    expectStatus(
      await admin.post(`/sales/${venda.id}/payments`, { method: 'cash', amount: total, tendered: total }, naUnidade()),
      201,
    );
    return venda.id;
  };
  const lerVenda = async (id: string) => {
    const res = await admin.get(`/sales/${id}`, naUnidade());
    expectStatus(res, 200);
    return SaleSchema.parse(res.body);
  };
  /** Cancela doses da venda paga, com a devolução em dinheiro; outra pessoa aprova. Devolve o id da devolução. */
  const cancelarDoses = async (saleId: string, quantity: number) => {
    const venda = await lerVenda(saleId);
    const pedido = await admin.post(
      `/sales/${saleId}/requests`,
      {
        kind: 'cancellation',
        version: venda.version,
        items: [{ itemId: venda.items[0]!.id, quantity }],
        refundPlan: [{ paymentId: venda.payments[0]!.id, method: 'cash', amount: `${String(150 * quantity)}.00` }],
        reason: 'Desistiu de parte das doses',
      },
      naUnidade(),
    );
    expectStatus(pedido, 201);
    const { id, saleVersion } = SaleRequestSchema.parse(pedido.body);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.post(`/sale-requests/${id}/approve`, { saleVersion }, naUnidade()), 200);
    return (await lerVenda(saleId)).refunds[0]!.id;
  };
  const previa = async (saleId: string) => {
    const res = await admin.post('/fiscal/previews', { saleId }, naUnidade());
    expectStatus(res, 200);
    return FiscalPreviewSchema.parse(res.body);
  };
  const cancelarNota = async (id: string) =>
    expectStatus(
      await admin.post(
        `/fiscal/documents/${id}/cancel`,
        { reason: 'Devolução parcial: a nota sai de novo pelo saldo' },
        naUnidade(),
      ),
      200,
    );
  const notasDa = async (saleId: string) => {
    const res = await admin.get(`/fiscal/documents?unitId=${unidade}&saleId=${saleId}`, naUnidade());
    expectStatus(res, 200);
    return FiscalDocumentPageSchema.parse(res.body).items;
  };
  const fila = () => t.app.get(FiscalQueueService).runOnce();

  it('configura o CNPJ; a venda paga entra na fila e o simulado autoriza com número e chave', async () => {
    const lista = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body);
    expect(lista.items.find((i) => i.legalEntityId === cnpj)).toMatchObject({ configured: false, enabled: false });
    // Ligar exige inscrição, município e serviço.
    expectProblem(
      await admin.put(`/fiscal/settings/${cnpj}`, { version: 0, enabled: true, issRate: '2.00' }),
      400,
      'validation_failed',
    );
    const config = await ligar();
    expect(config).toMatchObject({ configured: true, enabled: true, version: 1, cbsRate: '0.90', ibsRate: '0.10' });
    expect(config.enabledAt).not.toBeNull();
    expectProblem(await admin.put(`/fiscal/settings/${cnpj}`, configuracao()), 409, 'resource.version_conflict');

    // A venda paga antes de ligar não tem nota; a nova entra na fila sozinha.
    expect(await notasDa(com.vendaId)).toEqual([]);
    const venda = await vendaPaga();
    const [nota] = await notasDa(venda);
    expect(nota).toMatchObject({
      status: 'queued',
      environment: null,
      amount: '150.00',
      issAmount: '3.00',
      cbsAmount: '1.35',
      ibsAmount: '0.15',
      serviceCode: '040301',
      taker: { kind: 'person', name: familia.nomeMae },
      sale: { id: venda },
    });

    const r = await fila();
    expect(r).toMatchObject({ authorized: 1, rejected: 0 });
    const autorizada = FiscalDocumentSchema.parse((await admin.get(`/fiscal/documents/${nota!.id}`, naUnidade())).body);
    expect(autorizada).toMatchObject({ status: 'authorized', environment: 'simulated', number: '1', attempts: 1 });
    expect(autorizada.accessKey).toMatch(/^SIM\d{47}$/);
    // Uma nota válida por venda: rodar de novo não emite outra.
    expect(await fila()).toMatchObject({ authorized: 0 });

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'fiscal.' } }, orderBy: { id: 'asc' } }),
    );
    expect(eventos.map((e) => e.action)).toEqual(['fiscal.settings_updated', 'fiscal.document_authorized']);
    expect(eventos[0]!.changes).toMatchObject({ enabled: true, serviceCode: '040301', issRate: '2.00' });
    expect(eventos[1]).toMatchObject({
      actorUserId: null,
      entityId: nota!.id,
      changes: { number: '1', environment: 'simulated' },
    });
  });

  it('venda antiga à mão; rejeição, reenvio com a configuração corrigida e cancelamento com substituição', async () => {
    await ligar({ serviceCode: '999999' });
    // A venda paga antes de ligar vai à mão; de novo, recusa; venda não paga, recusa.
    const res = await admin.post('/fiscal/documents', { saleId: com.vendaId }, naUnidade());
    expectStatus(res, 201);
    const manual = FiscalDocumentSchema.parse(res.body);
    expect(manual.status).toBe('queued');
    expectProblem(
      await admin.post('/fiscal/documents', { saleId: com.vendaId }, naUnidade()),
      409,
      'fiscal.document_exists',
    );

    // O simulado recusa o código 999999.
    expect(await fila()).toMatchObject({ rejected: 1 });
    let nota = FiscalDocumentSchema.parse((await admin.get(`/fiscal/documents/${manual.id}`, naUnidade())).body);
    expect(nota).toMatchObject({ status: 'rejected', rejection: { code: 'E0312' } });
    expectProblem(
      await admin.post(
        `/fiscal/documents/${manual.id}/cancel`,
        { reason: 'Cancelamento de teste da nota' },
        naUnidade(),
      ),
      409,
      'fiscal.invalid_status',
    );

    // Corrige a configuração e reenvia: a nota pega o código novo e é autorizada.
    const atual = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body).items.find(
      (i) => i.legalEntityId === cnpj,
    )!;
    await ligar({ version: atual.version, serviceCode: '040301' });
    const reenvio = await admin.post(`/fiscal/documents/${manual.id}/retry`, {}, naUnidade());
    expectStatus(reenvio, 200);
    expect(FiscalDocumentSchema.parse(reenvio.body)).toMatchObject({ status: 'queued', serviceCode: '040301' });
    expect(await fila()).toMatchObject({ authorized: 1 });

    // Cancelamento: motivo de 15 caracteres ou mais; depois, a venda aceita outra nota (substituição).
    expectProblem(
      await admin.post(`/fiscal/documents/${manual.id}/cancel`, { reason: 'curto' }, naUnidade()),
      400,
      'validation_failed',
    );
    const cancelada = await admin.post(
      `/fiscal/documents/${manual.id}/cancel`,
      { reason: 'Tomador informado errado na venda' },
      naUnidade(),
    );
    expectStatus(cancelada, 200);
    nota = FiscalDocumentSchema.parse(cancelada.body);
    expect(nota).toMatchObject({ status: 'cancelled', cancelled: { userId: net.admin.id } });
    expectStatus(await admin.post('/fiscal/documents', { saleId: com.vendaId }, naUnidade()), 201);
  });

  it('devolução parcial: cancelada a nota do total, a substituta sai pelo saldo da venda', async () => {
    await ligar();
    const vendaId = await vendaPaga(2);
    expect(await fila()).toMatchObject({ authorized: 1 });
    const [original] = await notasDa(vendaId);
    expect(original).toMatchObject({ status: 'authorized', amount: '300.00' });

    // Uma das duas doses é devolvida em dinheiro: a venda fica em R$ 150,00, quitada, com devolução parcial.
    const devolucao = await cancelarDoses(vendaId, 1);
    expectStatus(await admin.post(`/sale-refunds/${devolucao}/execute`, {}, naUnidade()), 200);
    expect(await lerVenda(vendaId)).toMatchObject({
      status: 'confirmed',
      paymentStatus: 'partially_refunded',
      total: '150.00',
      openBalance: '0.00',
    });

    // A nota do total ainda vale: uma segunda, não. Cancelada, a prévia volta a oferecer a emissão.
    expectProblem(
      await admin.post('/fiscal/documents', { saleId: vendaId }, naUnidade()),
      409,
      'fiscal.document_exists',
    );
    expect(await previa(vendaId)).toMatchObject({ canEmit: false });
    await cancelarNota(original!.id);
    const oferta = await previa(vendaId);
    expect(oferta).toMatchObject({ canEmit: true, sale: { paid: true }, totals: { total: '150.00' } });
    expect(oferta.issues.map((i) => i.code)).not.toContain('not_paid');

    const res = await admin.post('/fiscal/documents', { saleId: vendaId }, naUnidade());
    expectStatus(res, 201);
    const substituta = FiscalDocumentSchema.parse(res.body);
    // ISS de 2% sobre o saldo, e não sobre o total original.
    expect(substituta).toMatchObject({ status: 'queued', amount: '150.00', issAmount: '3.00' });
    expect(await fila()).toMatchObject({ authorized: 1, rejected: 0 });
    expect((await notasDa(vendaId)).map((n) => [n.id, n.status, n.amount])).toEqual([
      [substituta.id, 'authorized', '150.00'],
      [original!.id, 'cancelled', '300.00'],
    ]);
    const retrato = await inTenant(owner, net.tenantId, (tx) =>
      tx.fiscalDocumentSnapshot.findFirstOrThrow({ where: { documentId: substituta.id } }),
    );
    expect(retrato.totalAmount.toFixed(2)).toBe('150.00');
  });

  it('devolução total: a venda cancelada não aceita nota substituta', async () => {
    await ligar();
    const vendaId = await vendaPaga(2);
    expect(await fila()).toMatchObject({ authorized: 1 });
    const [original] = await notasDa(vendaId);
    const devolucao = await cancelarDoses(vendaId, 2);
    await cancelarNota(original!.id);
    const semNota = async () => {
      expectProblem(
        await admin.post('/fiscal/documents', { saleId: vendaId }, naUnidade()),
        422,
        'fiscal.sale_not_paid',
      );
      expect(await notasDa(vendaId)).toMatchObject([{ status: 'cancelled' }]);
    };
    // Antes e depois de o dinheiro sair do caixa.
    await semNota();
    expectStatus(await admin.post(`/sale-refunds/${devolucao}/execute`, {}, naUnidade()), 200);
    await semNota();
  });

  it('venda sem pagamento e CNPJ desligado não emitem; a recepção não vê; o gerente não configura', async () => {
    const rascunho = await admin.post(
      '/sales',
      {
        unitId: unidade,
        payerPersonId: familia.maeId,
        items: [
          {
            itemKind: 'vaccine',
            itemId: sup.vacinaId,
            beneficiaryPersonId: familia.filhoId,
            quantity: 1,
            intent: 'immediate',
          },
        ],
      },
      naUnidade(),
    );
    const aberta = (rascunho.body as { id: string }).id;
    expectProblem(await admin.post('/fiscal/documents', { saleId: aberta }, naUnidade()), 422, 'fiscal.sale_not_paid');
    expectProblem(
      await admin.post('/fiscal/documents', { saleId: com.vendaId }, naUnidade()),
      422,
      'fiscal.not_configured',
    );
    // Desligado: a venda paga não entra na fila.
    expect(await notasDa(await vendaPaga())).toEqual([]);

    const recepcao = await signInWith(t, net.reception.email, net.reception.password);
    expectProblem(await recepcao.get(`/fiscal/documents?unitId=${unidade}`), 403, 'access.forbidden');
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.get(`/fiscal/documents?unitId=${unidade}`), 200);
    expectProblem(await gerente.put(`/fiscal/settings/${cnpj}`, configuracao()), 403, 'access.forbidden');
    expectNoInternalFields([...recepcao.responses, ...gerente.responses]);
  });

  it('rede suspensa no meio da rodada: não reserva nem emite nota nova, grava a emissão em curso e volta na reativação', async () => {
    await ligar();
    const vendas = [await vendaPaga(), await vendaPaga()];
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = row!.slug;
    const operator = 'Operador Fictício da Plataforma';
    const queue = t.app.get(FiscalQueueService);
    const situacao = () =>
      inTenant(owner, net.tenantId, (tx) =>
        tx.fiscalDocument.findMany({
          where: { saleId: { in: vendas } },
          select: { status: true, attempts: true },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        }),
      ).then((docs) => docs.map((d) => `${d.status}/${d.attempts}`));
    expect(await situacao()).toEqual(['queued/0', 'queued/0']);

    // 1. A lista da rodada foi lida antes da suspensão e ainda traz a rede: nenhuma nota é reservada.
    await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
    const lista = vi.spyOn(t.app.get(JobTenantsService), 'activeTenantIds').mockResolvedValue([net.tenantId]);
    try {
      expect(await fila()).toMatchObject({ tenants: 1, authorized: 0, rejected: 0, postponed: 0 });
    } finally {
      lista.mockRestore();
    }
    expect(await situacao()).toEqual(['queued/0', 'queued/0']);
    await reactivateTenant(owner, { slug, operator });

    // 2. A rede é suspensa durante a emissão da primeira nota: o resultado dela é gravado (a nota já saiu), e a
    //    segunda, já reservada, não é emitida: a reserva é desfeita sem contar a tentativa.
    const provider = (queue as unknown as { provider: { emit: (...args: unknown[]) => Promise<unknown> } }).provider;
    const original = provider.emit.bind(provider);
    const emit = vi.spyOn(provider, 'emit').mockImplementation(async (...args: unknown[]) => {
      if (emit.mock.calls.length === 1) {
        await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
      }
      return original(...args);
    });
    try {
      expect(await fila()).toMatchObject({ authorized: 1 });
      expect(emit).toHaveBeenCalledTimes(1);
    } finally {
      emit.mockRestore();
    }
    expect(await situacao()).toEqual(['authorized/1', 'queued/0']);

    // 3. Reativada, a nota sai na rodada seguinte, com uma tentativa só.
    await reactivateTenant(owner, { slug, operator });
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(await situacao()).toEqual(['authorized/1', 'authorized/1']);
  });
});
