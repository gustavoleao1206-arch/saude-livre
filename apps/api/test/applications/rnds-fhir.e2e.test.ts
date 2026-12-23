import {
  OfficialRecordConnectionTestSchema,
  OfficialRecordSettingsSchema,
  OfficialRecordUnitSettingsSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectNoInternalFields } from '../support/admin.js';
import { expectProblem, expectStatus, MINUTE } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { type FakeRnds, type FakeRndsBehavior, outcome, startFakeRnds } from '../support/fake-rnds.js';
import { chave, cnsValido } from '../support/patients.js';
import { CNES, FABRICANTE, HPV, RndsWorld } from '../support/rnds-world.js';

/**
 * O transmissor oficial do RIA-R (ADR-0066) contra uma RNDS FALSA local (nada sai da máquina), com dados fictícios: o
 * documento, os cabeçalhos, as respostas que não provam nada e a configuração da unidade. Não é homologação.
 */
describe('RNDS: transmissor do RIA-R e configuração da unidade (banco de teste, RNDS falsa)', () => {
  let owner: PrismaClient;
  let rnds: FakeRnds;
  let w: RndsWorld;

  beforeAll(async () => {
    owner = createOwnerClient();
    rnds = await startFakeRnds();
  });
  beforeEach(async () => {
    rnds.reset();
    w = await RndsWorld.create(owner, rnds);
    await w.completeRegistry();
  });
  afterEach(async () => {
    expectNoInternalFields([...w.admin.responses, ...w.gerente.responses]);
    await w.close();
  });
  afterAll(async () => {
    await rnds.close();
    await owner.$disconnect();
  });

  const state = async (id: string) => (await w.detail(id)).item.state;

  it('entra com o certificado, envia o documento com os cabeçalhos do guia e guarda o identificador da RNDS', async () => {
    await w.enableUnit(w.mcz, CNES.mcz);
    rnds.hits.length = 0;
    const a = await w.dose();
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.hits.map((h) => `${h.method} ${h.path}`)).toEqual(['POST /api/fhir/r4/Bundle']);
    const [post] = rnds.hits;
    expect(post!.headers['x-authorization-server']).toMatch(/^Bearer token-ficticio-/);
    expect(post!.headers.authorization).toBe(w.professionalCns);
    expect(post!.clientFingerprint).toMatch(/^[0-9a-f]{64}$/);
    const [doc] = rnds.documents;
    expect(doc!.bundle.identifier.value).toBe(a.id);
    expect(doc!.bundle.entry[0]!.resource).toMatchObject({
      status: 'final',
      subject: { identifier: { value: w.childCns } },
      author: [{ identifier: { value: CNES.mcz } }],
    });
    expect(doc!.bundle.entry[1]!.resource).toMatchObject({
      vaccineCode: { coding: [{ code: HPV }] },
      manufacturer: { identifier: { value: FABRICANTE } },
      lotNumber: 'LA1',
      site: { coding: [{ code: '4' }] },
      performer: [{ actor: { reference: `Practitioner/${w.professionalCns}` } }],
    });
    // A versão aceita fica cifrada: nenhum documento legível no banco nem na tela.
    const [version] = await w.db((tx) => tx.rndsVersion.findMany({ where: { applicationId: a.id } }));
    expect(version).toMatchObject({ number: 1, externalId: doc!.id, environment: 'homologation' });
    expect(Buffer.from(version!.documentSealed!).toString('latin1')).not.toContain(w.childCns);
    const d = await w.detail(a.id);
    expect(JSON.stringify(d)).not.toContain(w.childCns);
    expect(d).toMatchObject({ localId: a.id, externalId: doc!.id, attempts: 1 });
  });

  it('uma resposta que não prova nada vira consulta, nunca outro envio nem confirmação', async () => {
    await w.enableUnit(w.mcz, CNES.mcz);
    const a = await w.dose();
    const replies: FakeRndsBehavior[] = [
      { status: 200 },
      { status: 201 },
      { status: 202, headers: { Location: '/api/fhir/r4/Bundle/incerto' } },
      { status: 201, headers: { Location: '/api/fhir/r4/Bundle/um', 'Content-Location': '/api/fhir/r4/Bundle/outro' } },
      { status: 500, body: '<html>erro</html>' },
    ];
    for (const [index, reply] of replies.entries()) {
      rnds.plan.push(reply);
      await w.queue();
      expect(rnds.posts()).toBe(index + 1);
      expect(rnds.hits.at(-1)!.path).toMatch(/^\/api\/identifier\?/);
      expect(await state(a.id)).toBe('uncertain');
      // A segunda ausência libera um novo envio, com um intervalo que cresce a cada tentativa sem efeito.
      await w.advance(11 * MINUTE);
      if (index > 0) {
        await w.queue();
        expect(rnds.posts()).toBe(index + 1);
        expect(await state(a.id)).toBe('retrying');
        await w.advance(61 * MINUTE);
      }
    }
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.valid(a.id)).toHaveLength(1);
  });

  it('o registro achado com outra pessoa nunca é vinculado, e um só identificador não confirma duas doses', async () => {
    await w.enableUnit(w.mcz, CNES.mcz);
    rnds.plan.push({ status: 500 });
    rnds.lookupPlan.push({
      status: 200,
      body: [{ id: 'DE-OUTRA-PESSOA', cns: cnsValido(), date: '2026-12-22', relatesTo: [], status: 'final' }],
    });
    const a = await w.dose();
    await w.queue();
    expect(await w.detail(a.id)).toMatchObject({ externalId: null, item: { state: 'duplicate' } });

    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    const id = (await w.detail(b.id)).externalId!;
    rnds.plan.push({ status: 201, headers: { Location: `/api/fhir/r4/Bundle/${id}` } });
    const c = await w.dose({ dose: 'D3' });
    await w.queue();
    expect(await w.detail(c.id)).toMatchObject({ externalId: null, item: { state: 'duplicate' } });
  });

  it('depois do limite de falhas passageiras, para e pede uma pessoa; tentar de novo recomeça a conta', async () => {
    w.t.env.RNDS_RETRY_LIMIT = 3;
    await w.enableUnit(w.mcz, CNES.mcz);
    const a = await w.dose();
    for (let i = 0; i < 3; i += 1) {
      rnds.plan.push({ status: 429 });
      await w.queue();
      await w.advance(60 * MINUTE);
    }
    expect((await w.detail(a.id)).item).toMatchObject({ state: 'exhausted', action: 'retry' });
    await w.queue();
    expect(rnds.posts()).toBe(3);
    expectStatus(await w.resume(a.id, 'retry'), 200);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });

    // Com erro do servidor e a RNDS dizendo que nada chegou, os envios também não se repetem para sempre.
    const b = await w.dose({ dose: 'D2' });
    const posts = rnds.posts();
    for (let i = 0; i < 12; i += 1) {
      rnds.plan.splice(0, rnds.plan.length, { status: 500 });
      await w.queue();
      await w.advance(20 * MINUTE);
    }
    expect((await w.detail(b.id)).item).toMatchObject({ state: 'exhausted', action: 'retry' });
    expect(rnds.posts()).toBe(posts + 3);
    // Em lote, só volta o que pode ser repetido.
    rnds.plan.length = 0;
    const lote = await w.gerente.post(
      '/official-records/resume',
      { unitId: w.mcz, applicationIds: [a.id, b.id] },
      chave(),
    );
    expectStatus(lote, 200);
    expect(lote.body).toEqual({ resumed: 1, skipped: 1 });
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
  });

  it('BCG: sem o contato com hanseníase não sai; quem aplicou completa e o envio retoma', async () => {
    await w.enableUnit(w.mcz, CNES.mcz);
    const bcg = await w.vaccine('BCG fictícia', '15');
    const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: bcg.vaccineId }]);
    expect((await w.options(dose!.entitlementId)).ria).toMatchObject({ leprosyContact: true });
    const a = await w.apply(dose!.entitlementId, { dose: 'DU' });
    await w.queue();
    expect(rnds.posts()).toBe(0);
    const falta = await w.detail(a.id);
    expect(falta).toMatchObject({
      canCompleteContext: true,
      needsLeprosyContact: true,
      item: { state: 'missing_data' },
    });
    expect(falta.item.action).toBe('complete_context');
    // Só quem aplicou completa.
    expect((await w.detail(a.id, w.admin)).canCompleteContext).toBe(false);
    const path = `/applications/${a.id}/official-record/context`;
    expectProblem(
      await w.gerente.post(
        path,
        { unitId: w.mcz, reason: 'Informação completada', ria: { group: '000210', maternal: '1' } },
        chave(),
      ),
      400,
      'validation_failed',
    );
    expectStatus(
      await w.gerente.post(
        path,
        {
          unitId: w.mcz,
          reason: 'Informação completada',
          ria: { group: '000210', maternal: '1', leprosyContact: false },
        },
        chave(),
      ),
      200,
    );
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(JSON.stringify(rnds.valid(a.id)[0]!.bundle)).toContain('"valueBoolean":false');
  });

  it('configuração: testar não cria dose, ligar exige tudo em ordem e a credencial nova volta ao teste', async () => {
    const lista = await w.admin.get('/official-records/settings');
    expectStatus(lista, 200);
    const antes = OfficialRecordSettingsSchema.parse(lista.body);
    expect(antes).toMatchObject({ provider: 'fhir', environment: 'homologation', terminology: { overdue: false } });
    expect(antes.units.find((u) => u.unit.id === w.mcz)).toMatchObject({ channel: 'not_configured', credential: null });

    // Sem certificado, a unidade não testa nem liga.
    expectStatus(await w.saveSettings(w.mcz, { requesterId: '99', authorizedCnes: CNES.mcz }), 200);
    expectProblem(
      await w.admin.post(`/official-records/settings/${w.mcz}/test`),
      409,
      'official_record.channel_not_ready',
    );
    const ligar = {
      version: 1,
      requesterId: '99',
      authorizedCnes: CNES.mcz,
      sendsFrom: w.t.clock.now().toISOString(),
      enabled: true,
      soleSender: true,
    };
    expectProblem(await w.saveSettings(w.mcz, ligar), 409, 'official_record.channel_not_ready');
    await w.uploadCertificate(w.mcz);
    expectProblem(await w.saveSettings(w.mcz, ligar), 409, 'official_record.channel_not_ready');

    // A conexão recusada aparece como tal; a boa libera.
    rnds.tokenPlan.push({ status: 401, body: outcome('ERR882', 'Sem credenciamento') });
    const ruim = await w.admin.post(`/official-records/settings/${w.mcz}/test`);
    expectStatus(ruim, 200);
    expect(OfficialRecordConnectionTestSchema.parse(ruim.body).ok).toBe(false);
    expectProblem(await w.saveSettings(w.mcz, ligar), 409, 'official_record.channel_not_ready');
    const boa = await w.admin.post(`/official-records/settings/${w.mcz}/test`);
    expectStatus(boa, 200);
    expect(OfficialRecordConnectionTestSchema.parse(boa.body).ok).toBe(true);
    expect(rnds.posts()).toBe(0);
    expect(rnds.documents).toHaveLength(0);
    expect(await w.db((tx) => tx.vaccineApplication.count())).toBe(0);

    // Ligar pede a declaração de envio único e um início que não esteja no passado.
    expectProblem(await w.saveSettings(w.mcz, { ...ligar, soleSender: false }), 400, 'validation_failed');
    expectProblem(
      await w.saveSettings(w.mcz, {
        ...ligar,
        sendsFrom: new Date(w.t.clock.now().getTime() - 24 * 60 * MINUTE).toISOString(),
      }),
      422,
      'official_record.start_in_past',
    );
    const ligada = await w.saveSettings(w.mcz, ligar);
    expectStatus(ligada, 200);
    expect(OfficialRecordUnitSettingsSchema.parse(ligada.body)).toMatchObject({
      channel: 'ready',
      credential: { enabled: true, version: 2, authorizedCnes: CNES.mcz },
    });
    expectProblem(await w.saveSettings(w.mcz, ligar), 409, 'resource.version_conflict');

    // Pausar e retomar com o mesmo início, que já passou; e salvar outro campo com a RNDS fora do ar não desliga nada.
    expectStatus(await w.saveSettings(w.mcz, { ...ligar, version: 2, enabled: false }), 200);
    await w.advance(2 * 24 * 60 * MINUTE);
    expectStatus(await w.saveSettings(w.mcz, { ...ligar, version: 3 }), 200);
    await w.db((tx) =>
      tx.rndsUnitSettings.updateMany({
        where: { unitId: w.mcz },
        data: { connectionOk: false, connectionCode: 'RNDS-INDISPONIVEL', connectionAt: w.t.clock.now() },
      }),
    );
    const renovada = await w.saveSettings(w.mcz, { ...ligar, version: 4, validUntil: '2027-12-31' });
    expectStatus(renovada, 200);
    expect(OfficialRecordUnitSettingsSchema.parse(renovada.body)).toMatchObject({
      channel: 'unavailable',
      credential: { enabled: true, version: 5, validUntil: '2027-12-31' },
    });
    expectStatus(await w.admin.post(`/official-records/settings/${w.mcz}/test`), 200);

    // Trocar o número do solicitante derruba o teste: não continua ligada sem conferir.
    const trocada = { ...ligar, version: 5, requesterId: '100' };
    expectProblem(await w.saveSettings(w.mcz, trocada), 409, 'official_record.channel_not_ready');
    const parada = await w.saveSettings(w.mcz, { ...trocada, enabled: false });
    expectStatus(parada, 200);
    expect(OfficialRecordUnitSettingsSchema.parse(parada.body).channel).not.toBe('ready');
    const eventos = await w.db((tx) =>
      tx.auditEvent.findMany({ where: { action: { startsWith: 'official_records.' } }, select: { changes: true } }),
    );
    expect(eventos.length).toBeGreaterThanOrEqual(5);
    expect(JSON.stringify(eventos)).not.toMatch(/token-ficticio|PRIVATE KEY|senha/i);
  });
});
