import { FiscalNationalTestSchema, FiscalSettingsListSchema } from '@sl/contracts';
import { randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { createOwnerClient } from '../support/db.js';
import { type FakeSefin, startFakeSefin } from '../support/fake-sefin.js';
import { chave } from '../support/patients.js';

const SENHA = 'senha do A1 de teste';
const DAY = 24 * 60 * 60 * 1000;

/**
 * ADR-0049 §4.11: a DPS de teste de cada CNPJ na Produção Restrita, contra a Sefin FALSA local (TLS mútuo, XSD oficial e
 * assinatura conferidos). A configuração é a de um CNPJ em operação: a emissão automática ligada e o ambiente desligado.
 * O teste não pode mudar nada disso, nem criar nota, nem levar dado de paciente. Dados e A1 sintéticos.
 */
describe('fiscal: DPS de teste na Produção Restrita', () => {
  let owner: PrismaClient;
  let sefin: FakeSefin;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let cnpj: string;
  let cnpjNumero: string;

  beforeAll(async () => {
    owner = createOwnerClient();
    sefin = await startFakeSefin();
  });
  afterAll(async () => {
    await sefin.close();
    await owner.$disconnect();
  });

  const configuracao = async () => {
    const lista = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body);
    const item = lista.items.find((i) => i.legalEntityId === cnpj)!;
    return { version: item.version, enabled: item.enabled, national: item.national! };
  };
  const configurar = async (nacional: Record<string, unknown> = {}) => {
    const { version } = await configuracao();
    const res = await admin.put(`/fiscal/settings/${cnpj}`, {
      version,
      enabled: true,
      municipalRegistration: '123456',
      municipalityCode: '2704302',
      taxRegime: 'lucro_real',
      serviceCode: '040303',
      serviceDescription: 'Serviços de vacinação e imunização humana',
      issRate: '3.00',
      national: {
        environment: 'disabled',
        nbsCode: '123019900',
        dpsSeries: '1',
        dpsNextNumber: 500,
        approximateTaxes: { federal: '13.45', state: '0.00', municipal: '2.89' },
        ibsCbs: { cst: '200', classCode: '200029', operationIndicator: '030101' },
        ...nacional,
      },
    });
    expectStatus(res, 200);
  };
  const enviarCertificado = async (validade = 365 * DAY) => {
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj: cnpjNumero,
      password: SENHA,
      notBefore: new Date(agora - 400 * DAY),
      notAfter: new Date(agora + validade),
    }).toString('base64');
    expectStatus(
      await admin.post(`/fiscal/settings/${cnpj}/certificate`, { pfxBase64, password: SENHA }, chave()),
      201,
    );
  };
  const testar = (nav = admin, id = cnpj, opcoes = chave()) =>
    nav.post(`/fiscal/settings/${id}/national-test`, {}, opcoes);
  const notas = () => inTenant(owner, net.tenantId, (tx) => tx.fiscalDocument.count());

  beforeEach(async () => {
    sefin.emitPlan.length = 0;
    sefin.dpsReceived.length = 0;
    sefin.issued.clear();
    sefin.rejection = { codigo: 'E0310', descricao: 'Código de tributação nacional inexistente (falso).' };
    t = await createTestApp({
      env: {
        FISCAL_PROVIDER: 'disabled',
        NFSE_SEFIN_URL_HOMOLOGATION: sefin.url,
        // A de produção aponta para uma porta fechada: um envio por engano apareceria como falha.
        NFSE_SEFIN_URL_PRODUCTION: 'https://127.0.0.1:9/SefinNacional',
        NFSE_SEFIN_CA_FILE: sefin.caFile,
      },
    });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! }, include: { legalEntity: true } }),
    );
    cnpj = unit.legalEntityId;
    cnpjNumero = unit.legalEntity.cnpj;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });

  it('aceita: a DPS passa no XSD, sai sem tomador, de R$ 1,00, em tpAmb 2, e nada do CNPJ muda', async () => {
    await configurar();
    await enviarCertificado();
    const antes = await configuracao();
    const res = await testar();
    expectStatus(res, 200);
    const corpo = FiscalNationalTestSchema.parse(res.body);
    expect(corpo).toMatchObject({
      outcome: 'accepted',
      environment: 'homologation',
      number: '1',
      municipalityBlocked: false,
    });
    expect(corpo.accessKey).toMatch(/^2704302/);
    expect(corpo.approximateSource).toBe('tabela informada pelo administrador');

    // O servidor falso já conferiu o XSD v1.01 e a assinatura; aqui, o conteúdo.
    expect(sefin.dpsReceived).toHaveLength(1);
    const xml = sefin.dpsReceived[0]!.xml;
    expect(xml).toBe(corpo.dpsXml);
    expect(xml).toContain('<tpAmb>2</tpAmb>');
    expect(xml).toContain('<vServ>1.00</vServ>');
    expect(xml).toContain('<cNBS>123019900</cNBS>');
    expect(xml).toContain('TESTE DE INTEGRAÇÃO - SEM VALOR FISCAL.');
    expect(xml).not.toContain('<toma>');

    // O CNPJ continua como estava: emissão automática ligada, ambiente desligado, numeração de produção parada.
    const depois = await configuracao();
    expect(depois.enabled).toBe(true);
    expect(depois.national.environment).toBe('disabled');
    expect(depois.national.dpsNextNumber).toBe(antes.national.dpsNextNumber);
    expect(depois.version).toBe(antes.version);
    expect(await notas()).toBe(0);
    const sequencias = await inTenant(owner, net.tenantId, (tx) => tx.fiscalDpsSequence.findMany());
    expect(sequencias.map((s) => [s.environment, s.nextNumber])).toEqual([['homologation', 2n]]);

    const auditoria = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'fiscal.national_test_sent' } }),
    );
    expect(auditoria).toMatchObject({ entityType: 'fiscal_settings', entityId: cnpj, outcome: 'success' });
    expect(auditoria.changes).toEqual({ result: 'accepted', dpsId: corpo.dpsId, errorCodes: [] });
  });

  it('recusada só pela E0039: mostra a descrição da Sefin e diz que o município é que não aceita', async () => {
    await configurar();
    await enviarCertificado();
    sefin.rejection = {
      codigo: 'E0039',
      descricao: 'Município emissor não parametrizado para os emissores públicos.\nCPF 12345678909 de teste',
    };
    sefin.emitPlan.push('reject');
    const corpo = FiscalNationalTestSchema.parse((await testar()).body);
    expect(corpo).toMatchObject({ outcome: 'rejected', municipalityBlocked: true, accessKey: null });
    expect(corpo.errors).toEqual([
      {
        code: 'E0039',
        message: 'Município emissor não parametrizado para os emissores públicos. CPF *********** de teste',
        detail: null,
      },
    ]);
    // Outra recusa junto: já não é só o município.
    sefin.rejection = { codigo: 'E0310', descricao: 'Código inexistente.' };
    sefin.emitPlan.push('reject');
    const outra = FiscalNationalTestSchema.parse((await testar()).body);
    expect(outra).toMatchObject({ outcome: 'rejected', municipalityBlocked: false, number: '2' });
  });

  it('recusada só pela E0037 (a resposta real de 21/12/2026): o município fora do convênio também é do município', async () => {
    await configurar();
    await enviarCertificado();
    sefin.rejection = {
      codigo: 'E0037',
      descricao:
        'O código do município emissor informado na DPS é inexistente no cadastro de convênio municipal do sistema nacional.',
    };
    sefin.emitPlan.push('reject');
    const corpo = FiscalNationalTestSchema.parse((await testar()).body);
    expect(corpo).toMatchObject({ outcome: 'rejected', municipalityBlocked: true, accessKey: null });
    expect(corpo.errors.map((e) => e.code)).toEqual(['E0037']);
  });

  it('sem resposta da Sefin: diz que não respondeu e não reusa o número', async () => {
    await configurar();
    await enviarCertificado();
    sefin.emitPlan.push('unavailable', 'drop');
    const fora = FiscalNationalTestSchema.parse((await testar()).body);
    expect(fora).toMatchObject({ outcome: 'unavailable', number: '1', errors: [{ code: 'http_503' }] });
    const caiu = FiscalNationalTestSchema.parse((await testar()).body);
    expect(caiu).toMatchObject({ outcome: 'unavailable', number: '2', errors: [{ code: 'sem_resposta' }] });
    expect(FiscalNationalTestSchema.parse((await testar()).body)).toMatchObject({ outcome: 'accepted', number: '3' });
  });

  it('a mesma chave de idempotência devolve o mesmo resultado, sem um segundo envio', async () => {
    await configurar();
    await enviarCertificado();
    const opcoes = chave();
    const primeira = await testar(admin, cnpj, opcoes);
    const segunda = await testar(admin, cnpj, opcoes);
    expect(segunda.body).toEqual(primeira.body);
    expect(sefin.dpsReceived).toHaveLength(1);
    expectStatus(await admin.post(`/fiscal/settings/${cnpj}/national-test`, {}), 400);
  });

  it('sem A1 válido ou com a configuração incompleta: recusa com o motivo e não envia nada', async () => {
    await configurar();
    expectProblem(await testar(), 422, 'fiscal.national_test_certificate');
    // O A1 venceu depois de enviado.
    await enviarCertificado(5 * 60_000);
    t.clock.advance(6 * 60_000);
    expectProblem(await testar(), 422, 'fiscal.national_test_certificate');
    await enviarCertificado();
    await configurar({ nbsCode: null, approximateTaxes: null });
    const incompleta = await testar();
    expectProblem(incompleta, 422, 'fiscal.national_test_incomplete');
    expect((incompleta.body as { errors: { path: string }[] }).errors.map((e) => e.path)).toEqual([
      'national.nbsCode',
      'national.approximateTaxes',
    ]);
    expect(sefin.dpsReceived).toHaveLength(0);
    expect(await inTenant(owner, net.tenantId, (tx) => tx.fiscalDpsSequence.count())).toBe(0);
  });

  it('só quem administra a configuração fiscal da rede; CNPJ desconhecido responde 404', async () => {
    await configurar();
    await enviarCertificado();
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectProblem(await testar(gerente), 403, 'access.forbidden');
    // O CNPJ de outra rede responde igual a um inexistente (a prova entre redes está em test/isolation/routes.ts).
    expectProblem(await testar(admin, randomUUID()), 404, 'resource.not_found');
    expect(sefin.dpsReceived).toHaveLength(0);
  });
});
