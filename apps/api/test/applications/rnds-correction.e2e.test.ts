import { RectificationOptionsSchema, type VaccineApplication, VaccineApplicationSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuditService } from '../../src/core/audit/audit.service.js';
import { ClockService } from '../../src/core/clock/clock.service.js';
import { APP_ENV } from '../../src/core/config/config.module.js';
import { PiiCipher } from '../../src/core/crypto/pii.js';
import { JobTenantsService } from '../../src/core/maintenance/job-tenants.service.js';
import { TenantDb } from '../../src/core/tenancy/tenant-db.service.js';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { RiaAssembler } from '../../src/modules/official-records/ria-assembler.js';
import { RNDS_PROVIDER, type RndsProvider } from '../../src/modules/official-records/rnds-provider.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import { expectNoInternalFields } from '../support/admin.js';
import { expectProblem, expectStatus, MINUTE } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { type FakeRnds, outcome, type RiaDocument, startFakeRnds } from '../support/fake-rnds.js';
import { chave } from '../support/patients.js';
import { CNES, FABRICANTE, RndsWorld } from '../support/rnds-world.js';

type Json = Record<string, unknown>;
const relatesTo = (d: RiaDocument) => (d.entry[0]!.resource as { relatesTo?: Json[] }).relatesTo;
const doseCode = (d: RiaDocument) => {
  const { protocolApplied } = d.entry[1]!.resource as { protocolApplied: { doseNumberString: string }[] };
  return protocolApplied[0]!.doseNumberString;
};
const HOUR = 60 * MINUTE;
const REASON = 'Era a segunda dose (fictício)';

/**
 * ADR-0072: a correção na Central de um registro que a RNDS já tem sai como a retificação oficial dele (`replaces`, com o
 * identificador local original), uma vez, sem exclusão nem dose em dobro. Contra a RNDS falsa local: não é homologação.
 */
describe('Correção na Central e a retificação oficial (banco de teste, RNDS falsa)', () => {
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
  });
  afterEach(async () => {
    expectNoInternalFields([...w.admin.responses, ...w.gerente.responses]);
    // Uma dose nunca fica com dois registros valendo por causa de uma correção.
    const valid = rnds.documents.filter((d) => d.status === 'final');
    expect(new Set(valid.map((d) => d.localId)).size).toBe(valid.length);
    await w.close();
  });
  afterAll(async () => {
    await rnds.close();
    await owner.$disconnect();
  });

  const pronto = async () => {
    await w.completeRegistry();
    await w.enableUnit(w.mcz, CNES.mcz);
    rnds.hits.length = 0;
  };
  const state = async (id: string) => (await w.detail(id)).item.state;
  const states = (...list: { id: string }[]) => Promise.all(list.map((a) => state(a.id)));
  const deletes = () => rnds.hits.filter((h) => h.method === 'DELETE').length;
  const effect = async (id: string) => {
    const res = await w.admin.get(`/applications/${id}/rectification`);
    expectStatus(res, 200);
    return RectificationOptionsSchema.parse(res.body).officialEffect;
  };
  const request = (a: VaccineApplication, input: object = {}) => ({
    lotId: a.lot.id,
    dose: 'D2',
    site: a.site,
    appliedAt: a.applied.at,
    reason: REASON,
    ...input,
  });
  const corrigir = async (a: VaccineApplication, input: object = {}): Promise<VaccineApplication> => {
    const res = await w.admin.post(`/applications/${a.id}/rectification`, request(a, input), chave());
    expectStatus(res, 201);
    return VaccineApplicationSchema.parse(res.body);
  };
  const estornar = async (id: string) =>
    expectStatus(
      await w.admin.post(`/applications/${id}/reversal`, { reason: 'Lançamento errado (fictício)' }, chave()),
      200,
    );
  /** A hora corrigida não pode vir antes da venda: aqui, ela foi feita uma hora antes. */
  const vendaMaisCedo = () =>
    w.db(
      (tx) => tx.$executeRaw`UPDATE sales SET confirmed_at = confirmed_at - interval '1 hour', version = version + 1`,
    );
  /** Várias rodadas, com o intervalo que a consulta do resultado incerto exige. */
  const rodadas = async (n = 4) => {
    for (let i = 0; i < n; i += 1) {
      await w.advance(11 * MINUTE);
      await w.queue();
    }
  };
  /** Sai, a conexão cai depois da gravação e a consulta não responde: o resultado fica incerto. */
  const semResposta = async (como: 'drop' | 'lost') => {
    rnds.plan.push(como);
    rnds.lookupPlan.push({ status: 503 });
    await w.queue();
  };

  it('01. a dose aceita e corrigida gera uma única retificação, com o identificador original, e guarda as versões', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const v1 = (await w.detail(a.id)).externalId!;
    expect(await effect(a.id)).toBe('replace');

    const b = await corrigir(a);
    // Nada sai na hora da correção, e nada foi pedido para excluir.
    expect(rnds.posts()).toBe(1);
    expect(await states(a, b)).toEqual(['corrected', 'replacing']);
    expect(await w.db((tx) => tx.rndsOutbox.count({ where: { kind: 'cancel' } }))).toBe(0);
    const antes = await w.effects();
    expect(await w.queue()).toMatchObject({ confirmed: 1, failed: 0 });
    await rodadas(3);
    expect(await w.effects()).toEqual(antes);
    expect([rnds.posts(), deletes()]).toEqual([2, 0]);

    // Um registro valendo, com o identificador local original e a referência ao anterior.
    expect(rnds.valid(b.id)).toHaveLength(0);
    const [doc] = rnds.valid(a.id);
    expect(relatesTo(doc!.bundle)).toEqual([{ code: 'replaces', targetReference: { reference: `Composition/${v1}` } }]);
    expect([doseCode(rnds.documents[0]!.bundle), doseCode(doc!.bundle)]).toEqual(['1', '2']);
    expect(await states(a, b)).toEqual(['corrected', 'homologated']);

    // As duas aplicações contam a mesma história, com as duas versões.
    const [da, db] = [await w.detail(a.id, w.admin), await w.detail(b.id, w.admin)];
    const versions = [
      { number: 1, externalId: v1, status: 'replaced', replacesExternalId: null, reason: null },
      { number: 2, externalId: doc!.id, status: 'current', replacesExternalId: v1, reason: REASON },
    ];
    expect(da.versions).toMatchObject(versions);
    expect(db.versions).toMatchObject(versions);
    expect([da.localId, db.localId, db.externalId]).toEqual([a.id, a.id, doc!.id]);
    expect([da.correctedById, db.correctedById]).toEqual([b.id, null]);
    expect(da.actions).toEqual([]);
    expect(da.events.map((e) => e.title)).toContain('Registro corrigido na Central de Vacinação');
    expect(db.events).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ kind: 'decision', title: 'Retificação autorizada', detail: REASON }),
        expect.objectContaining({ kind: 'confirmed' }),
      ]),
    );
    // A RNDS aceita uma retificação por registro: a tela não oferece outra.
    await w.setManufacturer(w.sup.apresentacaoId, '142');
    expect((await w.detail(b.id, w.admin)).actions).not.toContain('replace');
    expectProblem(await w.decide(b.id, { decision: 'replace' }), 409, 'official_record.already_replaced');
    // A auditoria diz o que a correção fez, sem o motivo.
    const audit = await w.db((tx) => tx.auditEvent.findFirstOrThrow({ where: { action: 'application.rectified' } }));
    expect(audit.changes).toMatchObject({ rectifiesId: a.id, officialEffect: 'replace' });
    expect(JSON.stringify(audit)).not.toContain(REASON);
  });

  it('02. o que ainda não saiu, inclusive recusado, sai uma vez só, já corrigido e com o próprio identificador', async () => {
    await pronto();
    const a = await w.dose();
    expect(await effect(a.id)).toBe('first_send');
    const b = await corrigir(a);
    rnds.plan.push({ status: 422, body: outcome('ERR895', 'Paciente não encontrado') });
    await w.queue();
    expect(await states(a, b)).toEqual(['not_sent', 'rejected']);
    expect(await effect(b.id)).toBe('first_send');
    const c = await corrigir(b, { dose: 'D3' });
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await states(a, b, c)).toEqual(['not_sent', 'not_sent', 'homologated']);
    expect(rnds.documents.map((d) => d.localId)).toEqual([c.id]);
    expect(relatesTo(rnds.documents[0]!.bundle)).toBeUndefined();
    expect((await w.detail(c.id)).localId).toBe(c.id);
  });

  it('03. corrigida enquanto saía: espera a resposta e vira retificação, ou registro novo se ela foi recusada', async () => {
    await pronto();
    const a = await w.dose();
    let b!: VaccineApplication;
    rnds.plan.push(async () => {
      expect(await effect(a.id)).toBe('checking');
      b = await corrigir(a);
      const d = await w.detail(b.id, w.admin);
      expect(d).toMatchObject({ previousApplicationId: a.id, actions: [], item: { state: 'previous_record' } });
      expect(d.issues[0]!.message).toContain('em conferência na RNDS');
      return undefined;
    });
    // Na mesma rodada, aceita a original, a correção sai em seguida.
    expect(await w.queue()).toMatchObject({ confirmed: 2 });
    expect(await states(a, b)).toEqual(['corrected', 'homologated']);
    expect(rnds.valid(a.id)).toMatchObject([{ replaces: rnds.documents[0]!.id }]);

    const c = await w.dose();
    let d!: VaccineApplication;
    rnds.plan.push(async () => {
      d = await corrigir(c);
      return { status: 422, body: outcome('ERR895', 'Paciente não encontrado') };
    });
    await w.queue();
    // A recusa solta a correção na hora: ela não fica à espera de um registro que não existe.
    expect(await state(d.id)).not.toBe('previous_record');
    await w.queue();
    // Recusada, nada chegou lá: a original sai da fila sem pedir conserto, e a certa é o único registro.
    expect(await states(c, d)).toEqual(['not_sent', 'homologated']);
    expect([rnds.valid(c.id).length, rnds.valid(d.id).length]).toEqual([0, 1]);
    expect(deletes()).toBe(0);
  });

  it('04. com o resultado incerto, só a consulta responde: chegou, retifica; não chegou, registra uma vez', async () => {
    await pronto();
    for (const como of ['drop', 'lost'] as const) {
      const a = await w.dose();
      await semResposta(como);
      expect(await state(a.id)).toBe('uncertain');
      expect(await effect(a.id)).toBe('checking');
      const b = await corrigir(a);
      const posts = rnds.posts();
      expect(await state(b.id)).toBe('previous_record');
      // Liberar agora poderia pôr duas doses lá, e dizer que veio de outra via seria falso.
      expectProblem(await w.decide(b.id, { decision: 'release' }), 409, 'official_record.not_allowed');
      expectProblem(await w.decide(b.id, { decision: 'external' }), 409, 'official_record.not_allowed');
      await rodadas();
      expect(rnds.posts()).toBe(posts + 1);
      const chegou = como === 'drop';
      expect([rnds.valid(a.id).length, rnds.valid(b.id).length]).toEqual(chegou ? [1, 0] : [0, 1]);
      expect(await states(a, b)).toEqual([chegou ? 'corrected' : 'not_sent', 'homologated']);
      expect((await w.detail(b.id)).versions.map((v) => v.number)).toEqual(chegou ? [1, 2] : [1]);
    }
    expect(deletes()).toBe(0);
  });

  it('05. registrada por outra via ou antes do início do envio: nada sai sem a decisão de uma pessoa', async () => {
    await w.completeRegistry();
    const [fora, antiga] = [await w.dose(), await w.dose()];
    expectStatus(await w.decide(fora.id, { decision: 'external' }), 200);
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    rnds.hits.length = 0;
    expect([await effect(fora.id), await effect(antiga.id)]).toEqual(['other_system', 'before_start']);
    const certas = [await corrigir(fora), await corrigir(antiga)];
    await rodadas(2);
    expect(rnds.posts()).toBe(0);
    for (const [i, x] of certas.entries()) {
      const d = await w.detail(x.id, w.admin);
      // Alguém disse que a primeira está em outro sistema, agora com o dado errado: essa é olhada uma a uma.
      expect(d.item.state).toBe(i === 0 ? 'previous_record' : 'before_start');
      expect(d.issues[0]!.message).toContain(i === 0 ? 'registrado por outra via' : 'se lá também está certo');
      expect(d.actions).toEqual(['mark_external', 'release']);
      expect(d.localId).toBe(x.id);
    }
    expectStatus(await w.decide(certas[1]!.id, { decision: 'release' }), 200);
    await w.queue();
    expect(rnds.documents.map((d) => d.localId)).toEqual([certas[1]!.id]);
  });

  it('05b. a dose anterior ao início e corrigida entra na marcação em lote, uma vez, e nada sai', async () => {
    await w.completeRegistry();
    const [simples, uma, duas, fora, passou] = [
      await w.dose(),
      await w.dose(),
      await w.dose(),
      await w.dose(),
      await w.dose(),
    ];
    expectStatus(await w.decide(fora.id, { decision: 'external' }), 200);
    // Corrigida antes ou depois de o envio começar, dá no mesmo.
    const uma2 = await corrigir(uma);
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    rnds.hits.length = 0;
    await w.advance(MINUTE);
    const duas3 = await corrigir(await corrigir(duas), { dose: 'D3' });
    const fora2 = await corrigir(fora);
    // A data certa é depois do início: a dose era para sair por aqui, e uma pessoa olha.
    const passou2 = await corrigir(passou, { appliedAt: w.t.clock.now().toISOString() });
    expect(await states(uma, uma2, duas, duas3)).toEqual(['not_sent', 'before_start', 'not_sent', 'before_start']);
    expect(await states(simples, fora2, passou2)).toEqual(['before_start', 'previous_record', 'previous_record']);

    const lote = (ids: string[]) =>
      w.admin.post(
        '/official-records/external',
        { unitId: w.mcz, applicationIds: ids, reason: 'Registradas pelo sistema anterior (fictício)', confirm: true },
        chave(),
      );
    const todas = [simples, uma2, duas3, fora2, passou2].map((a) => a.id);
    // Dois pedidos ao mesmo tempo marcam cada uma só uma vez.
    const respostas = await Promise.all([lote(todas), lote(todas)]);
    for (const r of respostas) expectStatus(r, 200);
    expect(respostas.reduce((n, r) => n + (r.body as { marked: number }).marked, 0)).toBe(3);
    expect((await lote(todas)).body).toEqual({ marked: 0, skipped: 5 });
    expect(await states(simples, uma2, duas3)).toEqual(['external', 'external', 'external']);
    expect(await states(fora2, passou2)).toEqual(['previous_record', 'previous_record']);
    const decisoes = await w.db((tx) =>
      tx.rndsEvent.count({ where: { kind: 'decision', applicationId: { in: [simples.id, uma2.id, duas3.id] } } }),
    );
    expect(decisoes).toBe(3);
    await rodadas(2);
    expect([rnds.posts(), deletes()]).toEqual([0, 0]);
  });

  it('06. já retificada uma vez: a segunda correção espera a decisão sobre a versão que está na RNDS', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const b = await corrigir(a);
    await w.queue();
    expect(await effect(b.id)).toBe('already_replaced');
    const c = await corrigir(b, { dose: 'D3' });
    await rodadas(2);
    expect([rnds.posts(), deletes()]).toEqual([2, 0]);
    expect(await states(a, b, c)).toEqual(['corrected', 'exclusion_decision', 'previous_record']);
    const parada = await w.detail(c.id, w.admin);
    expect(parada).toMatchObject({ previousApplicationId: b.id, actions: ['mark_external', 'release'] });
    expect(parada.issues[0]!.message).toContain('retifica');

    // Excluída por decisão de uma pessoa, sai a versão certa como registro novo.
    const v2 = rnds.valid(a.id)[0]!.id;
    expectStatus(await w.decide(b.id, { decision: 'exclude', cause: 'duplicate' }), 200);
    await w.queue();
    await w.queue();
    expect(rnds.hits.filter((h) => h.method === 'DELETE').map((h) => h.path)).toEqual([`/api/fhir/r4/Bundle/${v2}`]);
    expect([rnds.valid(a.id).length, rnds.valid(c.id).length]).toEqual([0, 1]);
    expect(await states(a, b, c)).toEqual(['corrected', 'excluded', 'homologated']);
    expect((await w.detail(a.id)).versions.map((v) => v.status)).toEqual(['replaced', 'excluded']);
    expect((await w.detail(c.id)).versions).toMatchObject([{ number: 1, status: 'current' }]);

    // Mantida a anterior, a correção continua parada: a RNDS nunca recebe outra dose sozinha.
    const x = await w.dose();
    await w.queue();
    const y = await corrigir(x);
    await w.queue();
    const z = await corrigir(y, { dose: 'D3' });
    expectStatus(await w.decide(y.id, { decision: 'keep' }), 200);
    const posts = rnds.posts();
    await rodadas(2);
    expect(rnds.posts()).toBe(posts);
    expect(await states(y, z)).toEqual(['kept', 'previous_record']);
  });

  it('07. a retificação recusada deixa tentar de novo ou desistir, e desistir não impede a próxima correção', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const b = await corrigir(a);
    rnds.plan.push({ status: 422, body: outcome('ERR872', 'Substituição inválida') });
    await w.queue();
    const d = await w.detail(b.id, w.admin);
    expect(d.item.state).toBe('rejected');
    expect(d.actions).toEqual(expect.arrayContaining(['retry', 'keep_record']));
    expect(d.actions).not.toContain('mark_external');
    expect(d.events.map((e) => e.title)).toContain('Retificação recusada');
    expectProblem(await w.decide(b.id, { decision: 'external' }), 409, 'official_record.not_allowed');

    expectStatus(await w.decide(b.id, { decision: 'keep' }), 200);
    expect(await states(a, b)).toEqual(['corrected', 'kept']);
    expect(rnds.valid(a.id)[0]!.id).toBe(rnds.documents[0]!.id);
    expect(await effect(b.id)).toBe('replace');
    const c = await corrigir(b, { dose: 'D3' });
    await w.queue();
    expect(await states(a, b, c)).toEqual(['corrected', 'not_sent', 'homologated']);
    expect(rnds.valid(a.id)).toMatchObject([{ replaces: rnds.documents[0]!.id }]);
    expect(deletes()).toBe(0);

    // Recusada por falta de cadastro, volta sozinha quando alguém completa.
    const e = await w.dose();
    await w.queue();
    const f = await corrigir(e);
    await w.setManufacturer(w.sup.apresentacaoId, null);
    await w.queue();
    expect(await state(f.id)).toBe('missing_data');
    await w.queue();
    await w.setManufacturer(w.sup.apresentacaoId, FABRICANTE);
    await w.queue();
    expect(await states(e, f)).toEqual(['corrected', 'homologated']);
    expect(rnds.valid(e.id)).toHaveLength(1);
  });

  it('08. corrigida duas vezes antes de sair: só a última vale, e com a primeira retificação em dúvida ela espera', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const b = await corrigir(a);
    const c = await corrigir(b, { dose: 'D3' });
    await w.queue();
    expect(rnds.posts()).toBe(2);
    expect(await states(a, b, c)).toEqual(['corrected', 'not_sent', 'homologated']);
    expect(doseCode(rnds.valid(a.id)[0]!.bundle)).toBe('3');

    for (const como of ['lost', 'drop'] as const) {
      const x = await w.dose();
      await w.queue();
      const y = await corrigir(x);
      await semResposta(como);
      expect(await state(y.id)).toBe('uncertain');
      expect(await effect(y.id)).toBe('checking');
      const z = await corrigir(y, { dose: 'D3' });
      const posts = rnds.posts();
      expect(await state(z.id)).toBe('previous_record');
      await rodadas();
      // Não chegou: a segunda correção usa a retificação. Chegou: ela já foi usada, e uma pessoa decide.
      expect(rnds.posts()).toBe(como === 'lost' ? posts + 1 : posts);
      expect(await states(x, y, z)).toEqual(
        como === 'lost'
          ? ['corrected', 'not_sent', 'homologated']
          : ['corrected', 'exclusion_decision', 'previous_record'],
      );
      expect(rnds.valid(x.id)).toHaveLength(1);
      expect(doseCode(rnds.valid(x.id)[0]!.bundle)).toBe(como === 'lost' ? '3' : '2');
    }
    expect(deletes()).toBe(0);
  });

  it('09. a retificação pedida na tela de envios e a correção ao mesmo tempo gastam uma só', async () => {
    await pronto();
    const ria = { group: '001801', maternal: '2' };
    // Ainda não saiu: a correção assume o lugar, com a resposta já corrigida.
    const a = await w.dose();
    await w.queue();
    expectStatus(await w.decide(a.id, { decision: 'replace', ria }), 200);
    expect(await effect(a.id)).toBe('replace');
    const b = await corrigir(a);
    await w.queue();
    expect(rnds.posts()).toBe(2);
    expect(JSON.stringify(rnds.valid(a.id)[0]!.bundle)).toContain(ria.group);
    expect(await states(a, b)).toEqual(['corrected', 'homologated']);

    // Em dúvida, e depois aceita: a única já foi usada. A exclusão nasce parada, à espera de uma pessoa.
    const c = await w.dose();
    await w.queue();
    expectStatus(await w.decide(c.id, { decision: 'replace', ria }), 200);
    await semResposta('drop');
    expect(await effect(c.id)).toBe('checking');
    const d = await corrigir(c);
    const posts = rnds.posts();
    await rodadas();
    expect([rnds.posts(), deletes()]).toEqual([posts, 0]);
    expect(await states(c, d)).toEqual(['exclusion_decision', 'previous_record']);
  });

  it('10. o estorno depois da correção nunca exclui sozinho e aponta para a versão que está na RNDS', async () => {
    await pronto();
    // Antes de sair: na RNDS continua a original.
    const a = await w.dose();
    await w.queue();
    const b = await corrigir(a);
    await estornar(b.id);
    await rodadas(2);
    expect([rnds.posts(), deletes()]).toEqual([1, 0]);
    expect(await states(a, b)).toEqual(['exclusion_decision', 'not_sent']);
    const v1 = rnds.valid(a.id)[0]!.id;
    expectStatus(await w.decide(a.id, { decision: 'exclude', cause: 'wrong_patient' }), 200);
    await w.queue();
    expect(rnds.hits.at(-1)).toMatchObject({ method: 'DELETE', path: `/api/fhir/r4/Bundle/${v1}` });
    expect(await state(a.id)).toBe('excluded');

    // Depois de aceita: é a retificação que sai. A resposta perdida se resolve pelo identificador original.
    const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }]);
    const c = await w.apply(dose!.entitlementId);
    await w.queue();
    const d = await corrigir(c);
    await w.queue();
    await estornar(d.id);
    expect(await states(c, d)).toEqual(['corrected', 'exclusion_decision']);
    // Aplicada de novo, a dose espera a exclusão.
    const nova = await w.apply(dose!.entitlementId);
    await rodadas(1);
    expect(await state(nova.id)).toBe('previous_record');
    const v2 = rnds.valid(c.id)[0]!.id;
    expectStatus(await w.decide(d.id, { decision: 'exclude', cause: 'wrong_patient' }), 200);
    rnds.plan.push('drop');
    await rodadas();
    expect(rnds.hits.some((h) => h.path === `/api/fhir/r4/Bundle/${v2}`)).toBe(true);
    expect(await states(c, d, nova)).toEqual(['corrected', 'excluded', 'homologated']);
    expect([rnds.valid(c.id).length, rnds.valid(nova.id).length]).toEqual([0, 1]);

    // Com a retificação em dúvida: não chegou, a decisão é sobre a original; chegou, sobre a retificação.
    for (const como of ['lost', 'drop'] as const) {
      const x = await w.dose({ dose: 'D3' });
      await w.queue();
      const y = await corrigir(x);
      await semResposta(como);
      await estornar(y.id);
      const antes = deletes();
      await rodadas();
      expect(deletes()).toBe(antes);
      expect(await states(x, y)).toEqual(
        como === 'lost' ? ['exclusion_decision', 'not_sent'] : ['corrected', 'exclusion_decision'],
      );
      expect(rnds.valid(x.id)).toHaveLength(1);
    }
  });

  it('11. a correção que não muda nenhum dado oficial não gasta a retificação da dose', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    await vendaMaisCedo();
    const b = await corrigir(a, { dose: a.dose, appliedAt: new Date(Date.parse(a.applied.at) - 1000).toISOString() });
    await w.queue();
    await w.queue();
    expect(rnds.posts()).toBe(1);
    const d = await w.detail(b.id, w.admin);
    expect(d).toMatchObject({ localId: a.id, attempts: 0, item: { state: 'kept' } });
    expect(d.events.map((e) => e.kind)).toContain('unchanged');
    expect(d.versions).toMatchObject([{ number: 1, status: 'current' }]);
    // Uma correção de verdade depois ainda pode ser retificada.
    expect(await effect(b.id)).toBe('replace');
    const c = await corrigir(b, { site: 'right_vastus_lateralis', dose: b.dose });
    await w.queue();
    expect(await states(a, b, c)).toEqual(['corrected', 'not_sent', 'homologated']);
    expect(rnds.valid(a.id)).toMatchObject([{ replaces: rnds.documents[0]!.id }]);

    const x = await w.dose();
    await w.queue();
    await vendaMaisCedo();
    const y = await corrigir(x, { dose: x.dose, appliedAt: new Date(Date.parse(x.applied.at) - 1000).toISOString() });
    await w.queue();
    await estornar(y.id);
    expect(await states(x, y)).toEqual(['exclusion_decision', 'not_sent']);
  });

  it('12. duas correções, duas filas e a queda no meio nunca geram duas retificações nem outra dose', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    // Duplo clique com a mesma chave devolve o mesmo registro; duas pessoas ao mesmo tempo, só uma corrige.
    const key = chave();
    const cliques = await Promise.all([
      w.admin.post(`/applications/${a.id}/rectification`, request(a), key),
      w.admin.post(`/applications/${a.id}/rectification`, request(a), key),
      w.admin.post(`/applications/${a.id}/rectification`, request(a, { dose: 'D3' }), chave()),
    ]);
    const feitas = cliques.filter((r) => r.status === 201).map((r) => (r.body as { id: string }).id);
    expect(new Set(feitas).size).toBe(1);
    expect(cliques.filter((r) => r.status !== 201).every((r) => r.status === 409)).toBe(true);
    const id = feitas[0]!;
    expect(await w.db((tx) => tx.rndsOutbox.count({ where: { correctsApplicationId: a.id } }))).toBe(1);

    const get = <T>(token: unknown) => w.t.app.get<T>(token as never);
    const outra = new RndsQueueService(
      get<JobTenantsService>(JobTenantsService),
      get<TenantDb>(TenantDb),
      get<AuditService>(AuditService),
      get<ClockService>(ClockService),
      get<PiiCipher>(PiiCipher),
      get<RiaAssembler>(RiaAssembler),
      get<RndsProvider>(RNDS_PROVIDER),
      get(APP_ENV),
    );
    const [um, dois] = await Promise.all([w.queue(), outra.runOnce()]);
    expect(um.confirmed + dois.confirmed).toBe(1);
    expect(rnds.posts()).toBe(2);
    expect(rnds.valid(a.id)).toHaveLength(1);

    // A API cai com a retificação no ar: a reserva vencida só é consultada, e a resposta vem da RNDS.
    const b = await w.dose();
    await w.queue();
    const c = await corrigir(b);
    const provider = get<RndsProvider>(RNDS_PROVIDER);
    const abrir = provider.open.bind(provider);
    vi.spyOn(provider, 'open').mockImplementationOnce(async (...args) => {
      const session = await abrir(...args);
      return session && { submit: async (input) => (await session.submit(input), await new Promise<never>(() => {})) };
    });
    void outra.runOnce();
    await vi.waitFor(() => expect(rnds.posts()).toBe(4), { timeout: 5000 });
    await w.advance(11 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(4);
    expect(await states(b, c)).toEqual(['corrected', 'homologated']);
    expect((await w.detail(c.id)).versions).toHaveLength(2);
    expect(await state(id)).toBe('homologated');
  });

  it('13. o prazo da correção corre da correção, e o envio pausado a segura sem esconder o prazo', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    await w.advance(72 * HOUR);
    await w.db((tx) => tx.rndsUnitSettings.updateMany({ data: { enabled: false } }));
    const b = await corrigir(a);
    await w.queue();
    expect(rnds.posts()).toBe(1);
    const { item } = await w.detail(b.id);
    expect(item).toMatchObject({ state: 'waiting_channel', late: false });
    expect(Date.parse(item.deadlineAt!) - w.t.clock.now().getTime()).toBeGreaterThan(23 * HOUR);
    const painel = await w.gerente.get(`/official-records/summary?unitId=${w.mcz}`);
    expect(painel.body).toMatchObject({ late: 0, pending: 1 });
    await w.advance(25 * HOUR);
    expect((await w.overview()).late).toBe(1);
    await w.db((tx) => tx.rndsUnitSettings.updateMany({ data: { enabled: true } }));
    await w.queue();
    expect(await states(a, b)).toEqual(['corrected', 'homologated']);
    expect((await w.overview()).late).toBe(0);
  });

  it('14. o banco recusa a retificação fora da regra, mesmo que o código erre', async () => {
    await pronto();
    const [a, outra] = [await w.dose(), await w.dose()];
    await w.queue();
    const b = await corrigir(a);
    const tenantId = w.net.tenantId;
    const db = w.t.app.get(TenantDb);
    const as = (userId: string | null, data: object, id: string) =>
      db.runAs({ tenantId, userId }, (tx) => tx.rndsOutbox.updateMany({ where: { applicationId: id }, data }));
    const recusa = (p: Promise<unknown>, constraint: string) => expect(p).rejects.toThrow(constraint);
    const claim = { status: 'processing', environment: 'homologation' };
    const v = async (id: string) => (await w.detail(id)).externalId!;

    // O registro original não muda depois de criado, e a versão substituída é a aceita da mesma dose.
    await expect(as(w.net.manager.id, { correctsApplicationId: outra.id }, b.id)).rejects.toThrow();
    await recusa(as(null, { ...claim, replacesExternalId: await v(outra.id) }, b.id), 'rnds_outbox_correction');
    await recusa(as(null, { replacesExternalId: await v(a.id) }, b.id), 'rnds_outbox_immutable');
    // Desistir sem a recusa da RNDS, ou pela fila, não passa.
    const keep = { decision: 'keep', decidedAt: new Date(), status: 'skipped' };
    await recusa(as(w.net.manager.id, { ...keep, decidedBy: w.net.manager.id }, b.id), 'rnds_outbox_decision');
    // A fila não cria correção, e ninguém liga a correção a outra dose.
    const criar = (userId: string | null, applicationId: string, corrects: string) =>
      db.runAs({ tenantId, userId }, async (tx) => {
        await tx.$executeRaw`INSERT INTO rnds_outbox (tenant_id, application_id, unit_id, kind, corrects_application_id)
          VALUES (${tenantId}::uuid, ${applicationId}::uuid, ${w.mcz}::uuid, 'register', ${corrects}::uuid)`;
      });
    await recusa(criar(w.net.manager.id, outra.id, a.id), 'rnds_outbox_correction');
    await recusa(criar(null, b.id, a.id), 'rnds_outbox_correction');

    // Uma aceita, nenhuma outra: nem por outra linha, nem pela retificação da tela.
    await w.queue();
    const usada = await v(a.id);
    const doc = await w.db((tx) => tx.rndsVersion.findFirstOrThrow({ where: { replacesExternalId: usada } }));
    await expect(
      db.runAs({ tenantId, userId: null }, (tx) =>
        tx.rndsVersion.create({
          data: { ...doc, id: undefined, applicationId: outra.id, externalId: 'RNDS-FICTICIO-OUTRO' } as never,
        }),
      ),
    ).rejects.toThrow();
  });
});
