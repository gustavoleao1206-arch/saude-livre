import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { ApplicationOptionsSchema, VaccineApplicationSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { RiaAssembler } from '../../src/modules/official-records/ria-assembler.js';
import { FhirRndsProvider } from '../../src/modules/official-records/rnds-fhir-provider.js';
import type { RndsSubmission } from '../../src/modules/official-records/rnds-provider.js';
import { createTestApp, expectStatus, type TestApp, type TestBrowser } from '../support/auth-app.js';
import { inTenant, type NetworkFixture, seedNetwork } from '../support/auth-fixtures.js';
import { signInAdmin, signInWith } from '../support/admin.js';
import { type Comercial, semearComercial } from '../support/commerce.js';
import { createOwnerClient } from '../support/db.js';
import { chave, cnsValido, type Familia, semearFamilia } from '../support/patients.js';
import { semearSuprimentos, type Suprimentos } from '../support/supplies.js';

/** O que o servidor falso recebeu. */
interface Hit {
  method: string;
  url: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/**
 * Envio à RNDS, F2 (.ai/architecture/M08-datasus.md): o transmissor FHIR do RIA-R contra um servidor FALSO local
 * (nada sai da máquina), com dados fictícios no sl_test. O ambiente real não está ligado à configuração.
 */
describe('RNDS: transmissor FHIR do RIA-R contra um servidor falso (sl_test)', () => {
  let owner: PrismaClient;
  let t: TestApp;
  let net: NetworkFixture;
  let admin: TestBrowser;
  let gerente: TestBrowser;
  let unidade: string;
  let familia: Familia;
  let sup: Suprimentos;
  let com: Comercial;
  let server: Server;
  let base: string;
  let hits: Hit[];
  let reply: (hit: Hit) => { status: number; headers?: Record<string, string>; body?: string };

  beforeAll(async () => {
    owner = createOwnerClient();
    server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => chunks.push(c));
      req.on('end', () => {
        const hit = {
          method: req.method!,
          url: req.url!,
          headers: req.headers,
          body: Buffer.concat(chunks).toString(),
        };
        hits.push(hit);
        const r =
          req.url === '/token'
            ? { status: 200, body: JSON.stringify({ access_token: 'tok-ficticio', expires_in: 1_800_000 }) }
            : reply(hit);
        res.writeHead(r.status, { 'Content-Type': 'application/json', ...r.headers });
        res.end(r.body ?? '');
      });
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${String((server.address() as AddressInfo).port)}`;
  });
  beforeEach(async () => {
    hits = [];
    reply = () => ({ status: 201, headers: { Location: `${base}/api/fhir/r4/Bundle/RNDS-FICTICIO-1` } });
    t = await createTestApp();
    net = await seedNetwork(owner, t.clock.now());
    admin = await signInAdmin(t, net);
    gerente = await signInWith(t, net.manager.email, net.manager.password);
    unidade = net.manager.unitIds[0]!;
    const legalEntityId = (
      await inTenant(owner, net.tenantId, (tx) => tx.unit.findUniqueOrThrow({ where: { id: unidade } }))
    ).legalEntityId;
    familia = await semearFamilia(admin, 'A', t.clock.now());
    sup = await semearSuprimentos(admin, 'A', unidade, t.clock.now());
    com = await semearComercial(admin, 'A', unidade, legalEntityId, sup.vacinaId, familia);
  });
  afterEach(async () => {
    await t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
    await new Promise((resolve) => server.close(resolve));
  });

  const VACINADOR_CNS = cnsValido();

  async function aplicar(): Promise<{ applicationId: string; productId: string; lotNumber: string }> {
    expectStatus(
      await admin.put(`/users/${net.manager.id}/professional-registry`, {
        registry: { council: 'COREN', number: '123456', uf: 'AL', cns: VACINADOR_CNS },
      }),
      200,
    );
    const o = ApplicationOptionsSchema.parse(
      (await gerente.get(`/applications/options?unitId=${unidade}&entitlementId=${com.direitoId}`)).body,
    );
    const res = await gerente.post(
      '/applications',
      {
        unitId: unidade,
        entitlementId: com.direitoId,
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
        ria: { group: '000210', maternal: '1' },
      },
      chave(),
    );
    expectStatus(res, 201);
    const app = VaccineApplicationSchema.parse(res.body);
    const row = await inTenant(owner, net.tenantId, (tx) =>
      tx.vaccineApplication.findUniqueOrThrow({ where: { id: app.id }, select: { productId: true, lotId: true } }),
    );
    const lot = await inTenant(owner, net.tenantId, (tx) =>
      tx.stockLot.findUniqueOrThrow({ where: { id: row.lotId } }),
    );
    return { applicationId: app.id, productId: row.productId, lotNumber: lot.lotNumber };
  }

  const provider = () =>
    new FhirRndsProvider(
      {
        environment: 'homologation',
        requesterId: '99',
        approval: {
          tenantId: net.tenantId,
          unitId: unidade,
          cnes: '7654321',
          environment: 'homologation',
          requesterId: '99',
          soleTransmitter: true,
          from: new Date(0),
          until: new Date(t.clock.now().getTime() + 60_000),
          credentialUntil: new Date(t.clock.now().getTime() + 60_000),
          combinations: [{ vaccine: '107', dose: 'D1', manufacturer: '27880' }],
        },
        authUrl: `${base}/token`,
        bundleUrl: `${base}/api/fhir/r4/Bundle`,
      },
      t.app.get(RiaAssembler),
      t.clock,
    );
  const envio = (
    a: { applicationId: string; lotNumber: string },
    extra: Partial<RndsSubmission> = {},
  ): RndsSubmission => ({
    tenantId: net.tenantId,
    outboxId: '019a0000-0000-7000-8000-00000000ffff',
    kind: 'register',
    applicationId: a.applicationId,
    lotNumber: a.lotNumber,
    attempt: 1,
    registeredId: null,
    ...extra,
  });

  it('sem os dados do cadastro, não envia e diz o que falta; completo, envia e guarda o identificador da RNDS', async () => {
    const a = await aplicar();
    const p = provider();

    // A criança sem CPF nem CNS, a unidade sem CNES, a vacina sem código do SI-PNI e a apresentação sem fabricante.
    const falta = await p.submit(envio(a));
    expect(falta).toMatchObject({ ok: false, retryable: false, code: 'RNDS-FALTA' });
    expect(falta.ok ? '' : falta.message).toBe(
      'Falta no cadastro: CPF ou CNS da pessoa, CNES da unidade, código do SI-PNI da vacina, código do fabricante da apresentação. Complete e reprocesse.',
    );
    expect(hits).toEqual([]);

    // Completa o cadastro (CNS fictício da criança pela API; os códigos direto no banco do teste).
    const cnsCrianca = cnsValido();
    const pessoa = (await admin.get(`/patients/${familia.filhoId}`)).body as { version: number };
    expectStatus(await admin.patch(`/patients/${familia.filhoId}`, { version: pessoa.version, cns: cnsCrianca }), 200);
    await inTenant(owner, net.tenantId, async (tx) => {
      await tx.unit.update({ where: { id: unidade }, data: { cnes: '7654321' } });
      await tx.vaccine.update({ where: { id: sup.vacinaId }, data: { sipniCode: '107', version: { increment: 1 } } });
      await tx.vaccineProduct.update({
        where: { id: a.productId },
        data: { rndsManufacturerCode: '27880', version: { increment: 1 } },
      });
    });

    const ok = await p.submit(envio(a));
    expect(ok).toEqual({ ok: true, environment: 'homologation', externalId: 'RNDS-FICTICIO-1' });
    expect(hits.map((h) => `${h.method} ${h.url}`)).toEqual(['GET /token', 'POST /api/fhir/r4/Bundle']);
    const post = hits[1]!;
    expect(post.headers['x-authorization-server']).toBe('Bearer tok-ficticio');
    expect(post.headers.authorization).toBe(VACINADOR_CNS);
    const bundle = JSON.parse(post.body) as {
      identifier: { value: string };
      entry: { resource: Record<string, unknown> }[];
    };
    expect(bundle.identifier.value).toBe(a.applicationId);
    expect(bundle.entry[0]!.resource).toMatchObject({
      status: 'final',
      subject: { identifier: { value: cnsCrianca } },
      author: [{ identifier: { value: '7654321' } }],
    });
    expect(bundle.entry[1]!.resource).toMatchObject({
      vaccineCode: { coding: [{ code: '107' }] },
      manufacturer: { identifier: { value: '27880' } },
      lotNumber: a.lotNumber,
      site: { coding: [{ code: '4' }] },
      performer: [{ actor: { reference: `Practitioner/${VACINADOR_CNS}` } }],
    });

    // Recusa da RNDS (422): definitivo, com a mensagem sem números longos; o token é reaproveitado.
    reply = () => ({
      status: 422,
      body: JSON.stringify({ issue: [{ diagnostics: `Indivíduo ${cnsCrianca} não encontrado no CADSUS` }] }),
    });
    const recusa = await p.submit(envio(a));
    expect(recusa).toEqual({
      ok: false,
      retryable: false,
      code: 'RNDS-HTTP-422',
      message: 'Confira a identificação do paciente no CadSUS.',
    });
    // Resultado incerto: GET pelo identificador local, inclusive quando Location falta ou o status não é 201.
    for (const status of [200, 201, 503]) {
      reply = (hit) =>
        hit.method === 'GET'
          ? { status: 200, body: '[]' }
          : { status, headers: { 'Content-Location': '/api/fhir/r4/Bundle/incerto' } };
      const response = await p.submit(envio(a));
      expect(response).toMatchObject({ ok: false, retryable: false, code: 'RNDS-CONFERIR' });
      expect(hits.at(-1)!.url).toContain('/api/identifier?');
      expect(hits.at(-1)!.url).not.toContain(cnsCrianca);
    }
    const posts = hits.filter((h) => h.method === 'POST').length;
    reply = () => ({
      status: 200,
      body: JSON.stringify([{ id: 'RNDS-FICTICIO-1', status: 'final', cns: cnsCrianca, relatesTo: [] }]),
    });
    expect(await p.submit(envio(a, { reconcileOnly: true }))).toEqual(ok);
    expect(hits.filter((h) => h.method === 'POST')).toHaveLength(posts);
    expect(hits.filter((h) => h.url === '/token')).toHaveLength(1);

    // Confirmação e estorno clínico têm que existir no servidor antes de uma exclusão no ambiente de origem.
    const cancelInput = envio(a, { kind: 'cancel', registeredId: 'RNDS-FICTICIO-1' });
    expect(await p.submit(cancelInput)).toMatchObject({ ok: false, code: 'RNDS-SEM-REGISTRO' });
    await inTenant(owner, net.tenantId, (tx) =>
      tx.rndsOutbox.updateMany({
        where: { applicationId: a.applicationId, kind: 'register' },
        data: {
          status: 'confirmed',
          confirmedAt: t.clock.now(),
          environment: 'homologation',
          externalId: 'RNDS-FICTICIO-1',
        },
      }),
    );
    expectStatus(
      await admin.post(`/applications/${a.applicationId}/reversal`, { reason: 'Erro de registro confirmado' }, chave()),
      200,
    );
    reply = () => ({ status: 204 });
    expect(await p.submit(cancelInput)).toEqual(ok);
    expect(hits.at(-1)).toMatchObject({ method: 'DELETE', url: '/api/fhir/r4/Bundle/RNDS-FICTICIO-1', body: '' });
  });

  it('só https, a não ser em endereço local', () => {
    const assembler = t.app.get(RiaAssembler);
    expect(
      () =>
        new FhirRndsProvider(
          {
            environment: 'homologation',
            requesterId: '99',
            authUrl: 'http://rnds.example/token',
            bundleUrl: `${base}/b`,
          },
          assembler,
          t.clock,
        ),
    ).toThrow('https');
  });
});
