import {
  FiscalCertificateStateSchema,
  FiscalDistributionNotePageSchema,
  FiscalDocumentPageSchema,
  FiscalDocumentSchema,
  SaleRequestSchema,
  SaleSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalDistributionSyncService } from '../../src/modules/fiscal/fiscal-distribution-sync.service.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { reactivateTenant, suspendTenant } from '../../src/scripts/platform/platform-ops.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { noteXml } from '../support/distribution-fixture.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { chave, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

const SENHA = 'senha do A1 de teste';
const DAY = 24 * 60 * 60 * 1000;

/**
 * M13 (ADR-0020, C-21c): o adaptador `national` contra a Sefin FALSA local (TLS mútuo, XSD e assinatura conferidos
 * a cada pedido). O emissor padrão fica desligado: só o CNPJ com o emissor nacional ligado sai da fila. Dados e A1
 * sintéticos; nada sai da máquina.
 */
describe('fiscal: emissor nacional contra a Sefin falsa', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let unidade: string;
  let cnpj: string;
  let familia: Familia;
  let sup: Suprimentos;
  let fingerprint: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });

  const naUnidade = () => ({ headers: { ...chave().headers, 'X-Unit-Id': unidade } });
  const configurar = async (environment: 'homologation' | 'disabled', version = 0, enabled = true) => {
    const res = await admin.put(`/fiscal/settings/${cnpj}`, {
      version,
      enabled,
      municipalRegistration: '123456',
      municipalityCode: '2704302',
      taxRegime: 'lucro_real',
      serviceCode: '040301',
      serviceDescription: 'Aplicação de vacina',
      issRate: '2.00',
      national: {
        environment,
        nbsCode: '123019900',
        dpsSeries: '1',
        dpsNextNumber: 1,
        approximateTaxes: { federal: '13.45', state: '0.00', municipal: '2.00' },
        ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '030101' },
      },
    });
    expectStatus(res, 200);
  };

  beforeEach(async () => {
    sefin.emitPlan.length = 0;
    sefin.dpsReceived.length = 0;
    sefin.eventsReceived.length = 0;
    sefin.dpsLookups.length = 0;
    sefin.issued.clear();
    sefin.eventBehavior = 'ok';
    sefin.omitXml = false;
    sefin.danfseBehavior = 'ok';
    sefin.danfseRequests.length = 0;
    sefin.distribution.queue.length = 0;
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_SEFIN_URL_HOMOLOGATION: sefin.url,
        NFSE_ADN_URL_HOMOLOGATION: sefin.adnUrl,
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    unidade = net.manager.unitIds[0]!;
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: unidade }, include: { legalEntity: true } }),
    );
    cnpj = unit.legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    await semearComercial(admin, 'A', unidade, cnpj, sup.vacinaId, familia);
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: unit.legalEntity.cnpj,
      password: SENHA,
      notBefore: new Date(agora - DAY),
      notAfter: new Date(agora + 365 * DAY),
    }).toString('base64');
    const enviado = await admin.post(`/fiscal/settings/${cnpj}/certificate`, { pfxBase64, password: SENHA }, chave());
    expectStatus(enviado, 201);
    fingerprint = FiscalCertificateStateSchema.parse(enviado.body).certificate!.fingerprint;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });

  const vendaPaga = async () => {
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
    expectStatus(rascunho, 201);
    const venda = rascunho.body as { id: string; version: number };
    expectStatus(await admin.post(`/sales/${venda.id}/confirm`, { version: venda.version }, naUnidade()), 200);
    expectStatus(
      await admin.post(
        `/sales/${venda.id}/payments`,
        { method: 'cash', amount: '150.00', tendered: '150.00' },
        naUnidade(),
      ),
      201,
    );
    const res = await admin.get(`/fiscal/documents?unitId=${unidade}&saleId=${venda.id}`, naUnidade());
    return FiscalDocumentPageSchema.parse(res.body).items[0]!.id;
  };
  const fila = () => t.app.get(FiscalQueueService).runOnce();
  const nota = async (id: string) =>
    FiscalDocumentSchema.parse((await admin.get(`/fiscal/documents/${id}`, naUnidade())).body);
  const linha = (id: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.fiscalDocument.findUniqueOrThrow({ where: { id } }));
  const proximoNumero = async () =>
    (
      await inTenant(owner, net.tenantId, (tx) =>
        tx.fiscalSettings.findUniqueOrThrow({
          where: { tenantId_legalEntityId: { tenantId: net.tenantId, legalEntityId: cnpj } },
        }),
      )
    ).dpsNextNumber;

  it('emite com TLS mútuo: DPS no XSD e assinada com o A1, CPF do pagador, número e chave da Sefin', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    expect(await fila()).toMatchObject({ authorized: 1, rejected: 0, postponed: 0 });

    const autorizada = await nota(id);
    const emitida = [...sefin.issued.values()][0]!;
    expect(autorizada).toMatchObject({
      status: 'authorized',
      environment: 'homologation',
      number: String(emitida.number),
      accessKey: emitida.accessKey,
      issuedAt: '2026-11-29T13:00:00.000Z',
    });
    // A conexão foi feita com o certificado do CNPJ, e a DPS saiu com o CPF lido do cadastro cifrado.
    expect(sefin.dpsReceived).toHaveLength(1);
    expect(sefin.dpsReceived[0]!.clientFingerprint).toBe(fingerprint);
    const dps = sefin.dpsReceived[0]!.xml;
    expect(dps).toContain('<tpAmb>2</tpAmb>');
    expect(dps).toContain(`<toma><CPF>${familia.maeCpf}</CPF>`);
    expect(dps).toContain('<vServ>150.00</vServ>');
    expect(dps).not.toContain('<pAliq>');
    const row = await linha(id);
    expect(row).toMatchObject({ dpsSeries: '1', dpsNumber: 1n });
    expect(row.dpsId).toMatch(/^DPS27043022\d{14}00001000000000000001$/);
    expect(await proximoNumero()).toBe(2n);
  });

  it('a nota emitida pelo CRM volta na busca do Ambiente Nacional ligada à da venda, sem mudar nada nela (ADR-0050)', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    await fila();
    const antes = await linha(id);
    const { cnpj: emitente } = await inTenant(owner, net.tenantId, (tx) =>
      tx.legalEntity.findUniqueOrThrow({ where: { id: cnpj }, select: { cnpj: true } }),
    );
    const distribuida = noteXml({
      number: Number(antes.number),
      accessKey: antes.accessKey!,
      provider: { cnpj: emitente },
      taker: { cpf: familia.maeCpf },
      amount: '150.00',
    });
    const avulsa = noteXml({ number: 777, provider: { cnpj: emitente } });
    sefin.distribution.queue.push({ nsu: 1, type: 'NFSE', ...distribuida }, { nsu: 2, type: 'NFSE', ...avulsa });
    expectStatus(await admin.put(`/fiscal/distribution/${cnpj}`, { enabled: true, version: 0 }), 200);
    expect(await t.app.get(FiscalDistributionSyncService).runOnce()).toMatchObject({ notes: 2 });
    const res = await admin.get(`/fiscal/distribution/notes?legalEntityId=${cnpj}`);
    const { items } = FiscalDistributionNotePageSchema.parse(res.body);
    expect(items.map((n) => [n.number, n.fiscalDocumentId]).sort()).toEqual([
      [antes.number, id],
      ['777', null],
    ]);
    expect(await linha(id)).toEqual(antes);
  });

  it('rejeição da Sefin: rejeitada com o código; reenviada, consulta a DPS, reusa o mesmo Id e é autorizada', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('reject');
    expect(await fila()).toMatchObject({ rejected: 1 });
    expect(await nota(id)).toMatchObject({ status: 'rejected', rejection: { code: 'E0310' } });

    expectStatus(await admin.post(`/fiscal/documents/${id}/retry`, {}, naUnidade()), 200);
    expect(await fila()).toMatchObject({ authorized: 1 });
    const [primeira, segunda] = sefin.dpsReceived.map((d) => /<infDPS Id="([^"]+)"/.exec(d.xml)![1]);
    expect(segunda).toBe(primeira);
    expect(sefin.dpsLookups).toEqual([primeira]);
    expect(await proximoNumero()).toBe(2n);
  });

  it('a conexão cai depois de a Sefin gerar a nota: volta à fila e o reenvio acha a nota pela DPS, sem duplicar', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('drop');
    expect(await fila()).toMatchObject({ postponed: 1 });
    expect((await nota(id)).status).toBe('queued');

    t.clock.advance(2 * 60_000);
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(sefin.dpsReceived).toHaveLength(1);
    expect(sefin.issued.size).toBe(1);
    expect((await nota(id)).accessKey).toBe([...sefin.issued.values()][0]!.accessKey);
  });

  it('Sefin indisponível volta à fila; a duplicidade (E0014) recupera a nota já gerada', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('unavailable', 'duplicate');
    expect(await fila()).toMatchObject({ postponed: 1 });
    t.clock.advance(2 * 60_000);
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect((await nota(id)).status).toBe('authorized');
    expect(sefin.issued.size).toBe(1);
  });

  it('a venda muda depois da DPS reservada: a fila só consulta, e nunca envia a nota com o valor antigo', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('unavailable');
    expect(await fila()).toMatchObject({ postponed: 1 });
    const enviadas = sefin.dpsReceived.length;
    const { saleId, dpsId, snapshotId } = await linha(id);
    expect(dpsId).not.toBeNull();

    const venda = SaleSchema.parse((await admin.get(`/sales/${saleId}`, naUnidade())).body);
    const pedido = await admin.post(
      `/sales/${saleId}/requests`,
      {
        kind: 'cancellation',
        version: venda.version,
        items: [{ itemId: venda.items[0]!.id, quantity: 1 }],
        refundPlan: [{ paymentId: venda.payments[0]!.id, method: 'cash', amount: '150.00' }],
        reason: 'Desistiu da vacina',
      },
      naUnidade(),
    );
    expectStatus(pedido, 201);
    const { id: pedidoId, saleVersion } = SaleRequestSchema.parse(pedido.body);
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.post(`/sale-requests/${pedidoId}/approve`, { saleVersion }, naUnidade()), 200);

    t.clock.advance(2 * 60_000);
    expect(await fila()).toMatchObject({ authorized: 0, rejected: 1 });
    expect(sefin.dpsReceived).toHaveLength(enviadas);
    expect(sefin.dpsLookups).toEqual([dpsId]);
    expect(await linha(id)).toMatchObject({ status: 'rejected', rejectionCode: 'NFSE-CONFERIR', dpsId, snapshotId });
  });

  it('cancela por evento assinado; a recusa da Sefin vira fiscal.cancel_rejected e a nota continua autorizada', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    await fila();
    const { accessKey } = await nota(id);

    sefin.eventBehavior = 'reject';
    const recusa = await admin.post(
      `/fiscal/documents/${id}/cancel`,
      { reason: 'Serviço não foi prestado ao paciente', reasonCode: '2' },
      naUnidade(),
    );
    expectProblem(recusa, 422, 'fiscal.cancel_rejected');
    expect((recusa.body as { detail: string }).detail).toContain('E0822');
    expect((await nota(id)).status).toBe('authorized');

    sefin.eventBehavior = 'ok';
    sefin.omitXml = false;
    sefin.danfseBehavior = 'ok';
    sefin.danfseRequests.length = 0;
    const res = await admin.post(
      `/fiscal/documents/${id}/cancel`,
      { reason: 'Serviço não foi prestado ao paciente', reasonCode: '2' },
      naUnidade(),
    );
    expectStatus(res, 200);
    expect(FiscalDocumentSchema.parse(res.body).status).toBe('cancelled');
    const evento = sefin.eventsReceived.at(-1)!;
    expect(evento.accessKey).toBe(accessKey);
    expect(evento.xml).toContain(`<infPedReg Id="PRE${accessKey}101101">`);
    expect(evento.xml).toContain('<cMotivo>2</cMotivo><xMotivo>Serviço não foi prestado ao paciente</xMotivo>');
  });

  it('sem o A1 ativo, a nota é rejeitada com o motivo e nada vai à Sefin', async () => {
    await configurar('homologation');
    expectStatus(await admin.delete(`/fiscal/settings/${cnpj}/certificate`), 200);
    const id = await vendaPaga();
    expect(await fila()).toMatchObject({ rejected: 1 });
    expect(await nota(id)).toMatchObject({ status: 'rejected', rejection: { code: 'certificate_missing' } });
    expect(sefin.dpsReceived).toHaveLength(0);
    expect((await linha(id)).dpsId).toBeNull();
  });

  it('CNPJ com o emissor nacional desligado: com o padrão desligado, a nota fica na fila', async () => {
    await configurar('disabled');
    const id = await vendaPaga();
    expect(await fila()).toMatchObject({ authorized: 0, rejected: 0, postponed: 0 });
    expect((await nota(id)).status).toBe('queued');
    expect(sefin.dpsReceived).toHaveLength(0);
  });

  it('não libera o passivo ao ligar um canal ou reativar um CNPJ, mesmo após reinício da fila', async () => {
    await configurar('disabled');
    const id = await vendaPaga();
    await configurar('homologation', 1, false);
    expect(await fila()).toMatchObject({ authorized: 0, rejected: 0 });
    await configurar('homologation', 2);
    expect(await fila()).toMatchObject({ authorized: 0, rejected: 1 });
    expect(await nota(id)).toMatchObject({ status: 'rejected', rejection: { code: 'NFSE-FILA-ANTIGA' } });
    expect((await linha(id)).dpsId).toBeNull();
    expect(sefin.dpsReceived).toHaveLength(0);
    expectProblem(await admin.post(`/fiscal/documents/${id}/retry`, {}, naUnidade()), 409, 'fiscal.invalid_status');
    expectStatus(await admin.post(`/fiscal/documents/${id}/retry`, { channelReviewed: true }, naUnidade()), 200);
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(sefin.dpsReceived).toHaveLength(1);
    expect(await fila()).toMatchObject({ authorized: 0 });
  });

  it('limita tentativas e permite apenas consultar uma DPS em conferência', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('unavailable', 'unavailable', 'unavailable', 'unavailable', 'unavailable');
    for (const minutes of [1, 5, 15, 60]) {
      expect(await fila()).toMatchObject({ postponed: 1 });
      // Mantém ativa a sessão do fiscal enquanto o relógio sintético avança entre consultas.
      for (let elapsed = 0; elapsed < minutes + 1; elapsed += 5) {
        t.clock.advance(Math.min(5, minutes + 1 - elapsed) * 60_000);
        expectStatus(await admin.get('/me'), 200);
      }
    }
    expect(await fila()).toMatchObject({ rejected: 1 });
    const before = await linha(id);
    expect(before).toMatchObject({ status: 'rejected', rejectionCode: 'NFSE-CONFERIR' });
    const postCount = sefin.dpsReceived.length;
    const getCount = sefin.dpsLookups.length;
    expectStatus(await admin.post(`/fiscal/documents/${id}/retry`, {}, naUnidade()), 200);
    expect(await fila()).toMatchObject({ rejected: 1 });
    expect(sefin.dpsLookups).toHaveLength(getCount + 1);
    expect(sefin.dpsReceived).toHaveLength(postCount);
    expect(await linha(id)).toMatchObject({
      dpsId: before.dpsId,
      snapshotId: before.snapshotId,
      rejectionCode: 'NFSE-CONFERIR',
    });
  });

  // ---------------------------------------------------------------- ADR-0020 §5: XML cifrado e DANFSe

  const eventos = (action: string) =>
    inTenant(owner, net.tenantId, (tx) => tx.auditEvent.findMany({ where: { action }, orderBy: { id: 'asc' } }));

  it('guarda o XML autorizado cifrado (sem o CPF em claro) e o devolve no download, auditado sem o conteúdo', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    await fila();
    const emitida = [...sefin.issued.values()][0]!;
    expect(emitida.xml).toContain(familia.maeCpf);

    const row = await linha(id);
    expect(row.nfseXmlStoredAt).not.toBeNull();
    const guardado = Buffer.from(row.nfseXmlSealed!);
    expect(guardado.includes(Buffer.from(familia.maeCpf))).toBe(false);
    expect(guardado.includes(Buffer.from('NFSe'))).toBe(false);

    const res = await admin.get(`/fiscal/documents/${id}/xml`, naUnidade());
    expectStatus(res, 200);
    expect(res.headers['content-type']).toContain('application/xml');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="NFSe-${emitida.number}.xml"`);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toBe(emitida.xml);
    const [evento] = await eventos('fiscal.document_xml_downloaded');
    expect(evento).toMatchObject({ entityId: id, changes: { source: 'stored' } });
    expect(JSON.stringify(evento)).not.toContain(familia.maeCpf);
  });

  it('o XML que não veio na emissão é consultado na Sefin no primeiro download e guardado cifrado', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.omitXml = true;
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect((await linha(id)).nfseXmlSealed).toBeNull();
    // A Sefin fora do ar no download: indisponível, nada guardado.
    expectProblem(await admin.get(`/fiscal/documents/${id}/xml`, naUnidade()), 503, 'fiscal.provider_unavailable');

    sefin.omitXml = false;
    const primeiro = await admin.get(`/fiscal/documents/${id}/xml`, naUnidade());
    expectStatus(primeiro, 200);
    expect(primeiro.text).toBe([...sefin.issued.values()][0]!.xml);
    expect((await linha(id)).nfseXmlSealed).not.toBeNull();
    expectStatus(await admin.get(`/fiscal/documents/${id}/xml`, naUnidade()), 200);
    expect((await eventos('fiscal.document_xml_downloaded')).map((e) => e.changes)).toEqual([
      { source: 'sefin' },
      { source: 'stored' },
    ]);
  });

  it('DANFSe pedido ao ADN na hora, com o A1 do CNPJ, sem guardar; recusas sem dado pessoal', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    await fila();
    const { accessKey, number } = await nota(id);

    const res = await admin.get(`/fiscal/documents/${id}/danfse`, naUnidade());
    expectStatus(res, 200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['content-disposition']).toBe(`attachment; filename="DANFSe-${number}.pdf"`);
    expect(
      Buffer.from(res.body as Buffer)
        .subarray(0, 5)
        .toString(),
    ).toBe('%PDF-');
    expect(sefin.danfseRequests).toEqual([{ accessKey, clientFingerprint: fingerprint }]);
    expect(await eventos('fiscal.document_danfse_downloaded')).toHaveLength(1);

    sefin.danfseBehavior = 'missing';
    expectProblem(await admin.get(`/fiscal/documents/${id}/danfse`, naUnidade()), 409, 'fiscal.document_without_xml');
    sefin.danfseBehavior = 'error';
    expectProblem(await admin.get(`/fiscal/documents/${id}/danfse`, naUnidade()), 503, 'fiscal.provider_unavailable');
    expect(await eventos('fiscal.document_danfse_downloaded')).toHaveLength(1);
  });

  it('nota rejeitada ou fora do emissor nacional não tem XML nem DANFSe', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    sefin.emitPlan.push('reject');
    await fila();
    expectProblem(await admin.get(`/fiscal/documents/${id}/xml`, naUnidade()), 409, 'fiscal.document_without_xml');
    expectProblem(await admin.get(`/fiscal/documents/${id}/danfse`, naUnidade()), 409, 'fiscal.document_without_xml');
    expect(sefin.danfseRequests).toHaveLength(0);
  });

  it('rede suspensa entre a conferência e a reserva do número: a DPS não é reservada e nada vai à Sefin', async () => {
    await configurar('homologation');
    const id = await vendaPaga();
    const [row] = await owner.$queryRaw<{ slug: string }[]>`SELECT slug FROM tenants WHERE id = ${net.tenantId}::uuid`;
    const slug = row!.slug;
    const operator = 'Operador Fictício da Plataforma';
    // A conferência do process passa; a suspensão chega logo depois, antes de o emissor nacional reservar a DPS (que
    // confere de novo na própria transação).
    const queue = t.app.get(FiscalQueueService);
    const internals = queue as unknown as { stillActiveOrRelease: (...args: unknown[]) => Promise<boolean> };
    const conferir = internals.stillActiveOrRelease.bind(queue);
    const conferencia = vi.spyOn(internals, 'stillActiveOrRelease').mockImplementationOnce(async (...args) => {
      const active = await conferir(...args);
      await suspendTenant(owner, { slug, reason: 'Suspensão fictícia do teste', operator }, t.clock.now());
      return active;
    });
    try {
      expect(await fila()).toMatchObject({ authorized: 0, rejected: 0, postponed: 0 });
    } finally {
      conferencia.mockRestore();
    }
    expect(sefin.dpsReceived).toHaveLength(0);
    expect(await linha(id)).toMatchObject({ status: 'queued', attempts: 0, dpsId: null, dpsNumber: null });
    expect(await proximoNumero()).toBe(1n);

    await reactivateTenant(owner, { slug, operator });
    expect(await fila()).toMatchObject({ authorized: 1 });
    expect(await linha(id)).toMatchObject({ status: 'authorized', attempts: 1, dpsNumber: 1n });
  });
});
