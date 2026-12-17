import { FiscalSettingsListSchema, FiscalSettingsSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const SENHA = 'senha do A1 de teste';
const DAY = 24 * 60 * 60 * 1000;

/** M13 (ADR-0020, C-21b, contratos 0.24.0): o emissor nacional na configuração do CNPJ (dados sintéticos). */
describe('fiscal: emissor nacional na configuração do CNPJ', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let legalEntityId: string;
  let cnpj: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  const iniciar = async (env: { NFSE_PRODUCTION_ENABLED?: boolean } = {}) => {
    t = await createTestApp({ env });
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! }, include: { legalEntity: true } }),
    );
    legalEntityId = unit.legalEntityId;
    cnpj = unit.legalEntity.cnpj;
  };
  beforeEach(async () => {
    await iniciar();
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const nacional = (extra: object = {}) => ({
    environment: 'homologation',
    nbsCode: '123019900',
    specialTaxRegime: '0',
    dpsSeries: '1',
    dpsNextNumber: 1,
    sendIssRate: false,
    approximateTaxes: { federal: '13.45', state: '0.00', municipal: '5.00' },
    ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '030101' },
    ...extra,
  });
  const configuracao = (version: number, extra: object = {}) => ({
    version,
    enabled: true,
    municipalRegistration: '123456',
    municipalityCode: '2704302',
    taxRegime: 'lucro_real',
    serviceCode: '040301',
    serviceDescription: 'Aplicação de vacina',
    issRate: '2.00',
    ...extra,
  });
  const gravar = (corpo: object) => admin.put(`/fiscal/settings/${legalEntityId}`, corpo);
  const enviarA1 = async () => {
    const agora = t.clock.now().getTime();
    const pfxBase64 = syntheticA1({
      cnpj,
      password: SENHA,
      notBefore: new Date(agora - DAY),
      notAfter: new Date(agora + 365 * DAY),
    }).toString('base64');
    expectStatus(
      await admin.post(`/fiscal/settings/${legalEntityId}/certificate`, { pfxBase64, password: SENHA }, chave()),
      201,
    );
  };
  const linha = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.fiscalSettings.findUniqueOrThrow({
        where: { tenantId_legalEntityId: { tenantId: net.tenantId, legalEntityId } },
      }),
    );

  it('sem configuração: o emissor nacional vem desligado, com os padrões', async () => {
    const lista = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body);
    expect(lista.items.find((i) => i.legalEntityId === legalEntityId)!.national).toEqual({
      environment: 'disabled',
      nbsCode: null,
      specialTaxRegime: '0',
      dpsSeries: null,
      dpsNextNumber: 1,
      sendIssRate: false,
      approximateTaxes: null,
      ibsCbs: { cst: null, classCode: null, operationIndicator: null },
    });
  });

  it('liga a Produção Restrita com o A1: grava, devolve e audita; cliente sem `national` mantém o que está', async () => {
    await enviarA1();
    const res = await gravar(configuracao(0, { national: nacional({ dpsNextNumber: 120 }) }));
    expectStatus(res, 200);
    const salvo = FiscalSettingsSchema.parse(res.body);
    expect(salvo.national).toEqual({
      environment: 'homologation',
      nbsCode: '123019900',
      specialTaxRegime: '0',
      dpsSeries: '1',
      dpsNextNumber: 120,
      sendIssRate: false,
      approximateTaxes: { federal: '13.45', state: '0.00', municipal: '5.00' },
      ibsCbs: { cst: '000', classCode: '000001', operationIndicator: '030101' },
    });
    const auditoria = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findFirstOrThrow({ where: { action: 'fiscal.settings_updated' }, orderBy: { occurredAt: 'desc' } }),
    );
    expect(auditoria.changes).toMatchObject({
      nationalEnvironment: 'homologation',
      nbsCode: '123019900',
      dpsNextNumber: 120,
    });

    // A tela anterior à 0.24.0 não manda `national`: nada do emissor nacional muda.
    const antiga = await gravar(configuracao(salvo.version, { issRate: '3.00' }));
    expectStatus(antiga, 200);
    expect(FiscalSettingsSchema.parse(antiga.body).national).toEqual(salvo.national);
    expect((await linha()).dpsNextNumber).toBe(120n);
  });

  it('o próximo número só avança na mesma série; trocar de série aceita qualquer número', async () => {
    await enviarA1();
    let v = FiscalSettingsSchema.parse(
      (await gravar(configuracao(0, { national: nacional({ dpsNextNumber: 50 }) }))).body,
    );
    v = FiscalSettingsSchema.parse(
      (await gravar(configuracao(v.version, { national: nacional({ dpsNextNumber: 10 }) }))).body,
    );
    expect(v.national!.dpsNextNumber).toBe(50);
    v = FiscalSettingsSchema.parse(
      (await gravar(configuracao(v.version, { national: nacional({ dpsNextNumber: 75 }) }))).body,
    );
    expect(v.national!.dpsNextNumber).toBe(75);
    v = FiscalSettingsSchema.parse(
      (await gravar(configuracao(v.version, { national: nacional({ dpsSeries: '2', dpsNextNumber: 1 }) }))).body,
    );
    expect(v.national).toMatchObject({ dpsSeries: '2', dpsNextNumber: 1 });
  });

  it('sem o A1, não liga; produção travada no servidor; desligado não exige nada', async () => {
    expectProblem(await gravar(configuracao(0, { national: nacional() })), 422, 'fiscal.national_certificate_required');
    const desligado = await gravar(configuracao(0, { national: { environment: 'disabled' } }));
    expectStatus(desligado, 200);
    await enviarA1();
    expectProblem(
      await gravar(configuracao(1, { national: nacional({ environment: 'production' }) })),
      422,
      'fiscal.national_production_locked',
    );
    expect((await linha()).nationalEnvironment).toBe('disabled');
  });

  it('com a trava aberta (NFSE_PRODUCTION_ENABLED), a produção liga', async () => {
    await t.close();
    await iniciar({ NFSE_PRODUCTION_ENABLED: true });
    await enviarA1();
    expectProblem(
      await gravar(configuracao(0, { national: nacional({ environment: 'production' }) })),
      400,
      'validation_failed',
    );
    const res = await gravar(
      configuracao(0, { national: nacional({ environment: 'production', productionChannelConfirmed: true }) }),
    );
    expectStatus(res, 200);
    expect(FiscalSettingsSchema.parse(res.body).national!.environment).toBe('production');
  });

  it('recusa por campo o que a DPS não aceita', async () => {
    await enviarA1();
    const campos = async (corpo: object) => {
      const res = await gravar(corpo);
      expectProblem(res, 400, 'validation_failed');
      return (res.body as { errors: { path: string }[] }).errors.map((e) => e.path).sort();
    };
    expect(
      await campos(
        configuracao(0, {
          national: nacional({
            nbsCode: null,
            dpsSeries: null,
            approximateTaxes: null,
            ibsCbs: { cst: null, classCode: null },
          }),
        }),
      ),
    ).toEqual([
      'national.approximateTaxes',
      'national.dpsSeries',
      'national.ibsCbs.classCode',
      'national.ibsCbs.cst',
      'national.nbsCode',
    ]);
    expect(
      await campos(
        configuracao(0, {
          national: nacional({ ibsCbs: { cst: '000', classCode: '200001', operationIndicator: null } }),
        }),
      ),
    ).toEqual(['national.ibsCbs.classCode']);
    expect(await campos(configuracao(0, { taxRegime: 'simples_nacional', national: nacional() }))).toEqual([
      'national.environment',
    ]);
    expect(await campos(configuracao(0, { national: nacional({ dpsSeries: '90000' }) }))).toEqual([
      'national.dpsSeries',
    ]);
    expect(await campos(configuracao(0, { municipalRegistration: '1234567890123456', national: nacional() }))).toEqual([
      'municipalRegistration',
    ]);

    // Com o emissor já ligado, a tela antiga também não consegue tirar o que a DPS precisa.
    const ligado = FiscalSettingsSchema.parse((await gravar(configuracao(0, { national: nacional() }))).body);
    expect(await campos(configuracao(ligado.version, { taxRegime: 'simples_nacional' }))).toEqual(['taxRegime']);
    expect(await campos(configuracao(ligado.version, { enabled: false, serviceCode: null }))).toEqual(['serviceCode']);
  });
});
