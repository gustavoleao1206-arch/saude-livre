import { FiscalCertificateStateSchema, FiscalDocumentPageSchema, FiscalDocumentSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalQueueService } from '../../src/modules/fiscal/fiscal-queue.service.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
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
  const configurar = async (environment: 'homologation' | 'disabled') => {
    const res = await admin.put(`/fiscal/settings/${cnpj}`, {
      version: 0,
      enabled: true,
      municipalRegistration: '123456',
      municipalityCode: '2704302',
      taxRegime: 'lucro_real',
      serviceCode: '040301',
      serviceDescription: 'Aplicação de vacina',
      issRate: '2.00',
      national: {
        environment,
        nbsCode: '123012100',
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
    t = await createTestApp({
      env: { FISCAL_PROVIDER: 'disabled', NFSE_SEFIN_URL_HOMOLOGATION: sefin.url, NFSE_SEFIN_CA_FILE: sefin.caFile },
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
});
