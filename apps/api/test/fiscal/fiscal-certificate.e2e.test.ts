import { FiscalCertificateStateSchema, FiscalSettingsListSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { FiscalCertificatesService } from '../../src/modules/fiscal/fiscal-certificates.service.js';
import { runInTenantTransaction } from '../../src/core/tenancy/tenant-transaction.js';
import { syntheticA1 } from '../support/a1-fixture.js';
import { createTestApp, expectProblem, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { expectNoInternalFields, signInAdmin, signInWith } from '../support/admin.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

const SENHA = 'senha do A1 de teste';
const DAY = 24 * 60 * 60 * 1000;

/** M13 (ADR-0020): certificado A1 cifrado por CNPJ (sl_test; certificados sintéticos). */
describe('fiscal: certificado A1 do CNPJ', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let legalEntityId: string;
  let cnpj: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    const unit = await inTenant(owner, net.tenantId, (tx) =>
      tx.unit.findUniqueOrThrow({ where: { id: net.manager.unitIds[0]! }, include: { legalEntity: true } }),
    );
    legalEntityId = unit.legalEntityId;
    cnpj = unit.legalEntity.cnpj;
  });
  afterEach(async () => {
    expectNoInternalFields(admin.responses);
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  const caminho = () => `/fiscal/settings/${legalEntityId}/certificate`;
  /** Validade em torno do relógio falso do teste (a API confere contra ele). */
  const pfx = (extra: { cnpj?: string | null; password?: string; notBefore?: Date; notAfter?: Date } = {}) => {
    const agora = t.clock.now().getTime();
    return syntheticA1({
      cnpj: extra.cnpj === undefined ? cnpj : extra.cnpj,
      password: extra.password ?? SENHA,
      notBefore: extra.notBefore ?? new Date(agora - DAY),
      notAfter: extra.notAfter ?? new Date(agora + 365 * DAY),
    }).toString('base64');
  };
  const enviar = (corpo: object) => admin.post(caminho(), corpo, chave());
  const linhas = () =>
    inTenant(owner, net.tenantId, (tx) =>
      tx.fiscalCertificate.findMany({ where: { legalEntityId }, orderBy: { uploadedAt: 'asc' } }),
    );

  it('sem certificado: nulo, e a configuração diz que não há', async () => {
    const res = await admin.get(caminho());
    expectStatus(res, 200);
    expect(FiscalCertificateStateSchema.parse(res.body).certificate).toBeNull();
    const lista = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body);
    const item = lista.items.find((i) => i.legalEntityId === legalEntityId)!;
    expect(item.certificateConfigured).toBe(false);
    expect(item.certificateExpiresAt).toBeNull();
  });

  it('envio: guarda cifrado, devolve só metadados, audita sem segredo e o emissor consegue abrir', async () => {
    const arquivo = pfx();
    const res = await enviar({ pfxBase64: arquivo, password: SENHA });
    expectStatus(res, 201);
    const { certificate } = FiscalCertificateStateSchema.parse(res.body);
    expect(certificate).toMatchObject({ status: 'active', cnpj, issuerName: 'AC SINTETICA DE TESTE', ended: null });
    expect(certificate!.expiresInDays).toBeGreaterThan(300);
    expect(certificate!.uploaded.userId).toBe(net.admin.id);
    const texto = JSON.stringify(res.body);
    expect(texto).not.toContain(SENHA);
    expect(texto).not.toContain(arquivo.slice(0, 40));

    const [linha] = await linhas();
    expect(Buffer.from(linha!.pfxSealed).includes(Buffer.from(arquivo, 'base64').subarray(0, 32))).toBe(false);
    expect(Buffer.from(linha!.passwordSealed).toString('utf8')).not.toContain(SENHA);

    const aberto = await runInTenantTransaction(owner, { tenantId: net.tenantId, userId: net.admin.id }, (tx) =>
      t.app.get(FiscalCertificatesService).openActive(tx, net.tenantId, legalEntityId),
    );
    expect(aberto?.password).toBe(SENHA);
    expect(aberto?.cnpj).toBe(cnpj);
    expect(aberto?.privateKeyPem).toContain('PRIVATE KEY');

    const eventos = await inTenant(owner, net.tenantId, (tx) =>
      tx.auditEvent.findMany({ where: { action: 'fiscal.certificate_uploaded' } }),
    );
    expect(eventos).toHaveLength(1);
    expect(JSON.stringify(eventos[0]!.changes)).not.toContain(SENHA);
    expect(eventos[0]!.changes).toMatchObject({ cnpj, fingerprint: certificate!.fingerprint });

    const lista = FiscalSettingsListSchema.parse((await admin.get('/fiscal/settings')).body);
    const item = lista.items.find((i) => i.legalEntityId === legalEntityId)!;
    expect(item.certificateConfigured).toBe(true);
    expect(item.certificateExpiresAt).toBe(certificate!.notAfter);
  });

  it('recusas: senha errada, sem CNPJ ICP-Brasil, vencido e CNPJ de outra empresa; nada é gravado', async () => {
    expectProblem(await enviar({ pfxBase64: pfx(), password: 'outra' }), 422, 'fiscal.certificate_invalid');
    expectProblem(await enviar({ pfxBase64: 'QUJDRA==', password: SENHA }), 422, 'fiscal.certificate_invalid');
    expectProblem(
      await enviar({ pfxBase64: pfx({ cnpj: null }), password: SENHA }),
      422,
      'fiscal.certificate_without_cnpj',
    );
    const agora = t.clock.now().getTime();
    expectProblem(
      await enviar({
        pfxBase64: pfx({ notBefore: new Date(agora - 400 * DAY), notAfter: new Date(agora - DAY) }),
        password: SENHA,
      }),
      422,
      'fiscal.certificate_expired',
    );
    const outraRaiz = cnpj.startsWith('9') ? `1${cnpj.slice(1)}` : `9${cnpj.slice(1)}`;
    expectProblem(
      await enviar({ pfxBase64: pfx({ cnpj: outraRaiz }), password: SENHA }),
      422,
      'fiscal.certificate_cnpj_mismatch',
    );
    expect(await linhas()).toHaveLength(0);
  });

  it('certificado da filial (mesma raiz de CNPJ) é aceito', async () => {
    const filial = `${cnpj.slice(0, 8)}000299`;
    const res = await enviar({ pfxBase64: pfx({ cnpj: filial }), password: SENHA });
    expectStatus(res, 201);
    expect(FiscalCertificateStateSchema.parse(res.body).certificate?.cnpj).toBe(filial);
  });

  it('enviar outro encerra o anterior (um ativo por CNPJ); remover encerra o ativo e fica no histórico', async () => {
    expectStatus(await enviar({ pfxBase64: pfx(), password: SENHA }), 201);
    t.clock.advance(60_000);
    expectStatus(await enviar({ pfxBase64: pfx({ password: 'nova senha' }), password: 'nova senha' }), 201);
    let todas = await linhas();
    expect(todas.map((l) => l.status)).toEqual(['replaced', 'active']);
    expect(todas[0]!.endedBy).toBe(net.admin.id);

    t.clock.advance(60_000);
    const removido = await admin.delete(caminho());
    expectStatus(removido, 200);
    expect(FiscalCertificateStateSchema.parse(removido.body).certificate).toBeNull();
    todas = await linhas();
    expect(todas.map((l) => l.status)).toEqual(['replaced', 'removed']);
    expectProblem(await admin.delete(caminho()), 404, 'resource.not_found');
  });

  it('só quem configura o fiscal da rede: o gerente da unidade recebe 403', async () => {
    const gerente = await signInWith(t, net.manager.email, net.manager.password);
    expectStatus(await gerente.get(caminho()), 403);
    expectStatus(await gerente.post(caminho(), { pfxBase64: pfx(), password: SENHA }, chave()), 403);
    expectStatus(await gerente.delete(caminho()), 403);
  });

  it('o banco não deixa mudar o certificado gravado (só o encerramento)', async () => {
    expectStatus(await enviar({ pfxBase64: pfx(), password: SENHA }), 201);
    const [linha] = await linhas();
    await expect(
      inTenant(owner, net.tenantId, (tx) =>
        tx.fiscalCertificate.update({ where: { id: linha!.id }, data: { notAfter: new Date('2099-01-01T00:00:00Z') } }),
      ),
    ).rejects.toThrow(/só o encerramento muda/);
  });
});
