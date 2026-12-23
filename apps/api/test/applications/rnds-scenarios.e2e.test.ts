import { VaccineApplicationSchema } from '@sl/contracts';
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
import { CNES, FABRICANTE, HPV, RndsWorld } from '../support/rnds-world.js';

type Resource = Record<string, unknown>;
const composition = (d: RiaDocument) =>
  d.entry[0]!.resource as Resource & {
    subject: { identifier: { value: string } };
    author: { identifier: { value: string } }[];
    relatesTo?: { code: string; targetReference: { reference: string } }[];
  };
const immunization = (d: RiaDocument) =>
  d.entry[1]!.resource as Resource & {
    vaccineCode: { coding: { code: string }[] };
    lotNumber: string;
    manufacturer: { identifier: { value: string } };
  };

/**
 * Envio ao DATASUS (ADR-0066): os 10 cenários do pedido do proprietário, contra uma RNDS falsa local (certificado,
 * token, envio e consulta). Prova as regras do CRM; não é homologação. Todos os dados são fictícios.
 */
describe('Envio ao DATASUS: os 10 cenários do pedido (banco de teste, RNDS falsa)', () => {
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
    // Nenhum documento, nome ou token em endereço: só o identificador local e o da RNDS.
    for (const hit of rnds.hits) {
      if (w.childCns) expect(hit.path).not.toContain(w.childCns);
      expect(hit.path).not.toContain('token-ficticio');
    }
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

  it('01. venda de pacote sem aplicação gera zero envios; uma aplicação do pacote gera um único registro', async () => {
    await pronto();
    const pacote = await w.package(w.sup.vacinaId, 2);
    const doses = await w.sell([{ itemKind: 'package', itemId: pacote }]);
    expect(doses).toHaveLength(2);
    expect(await w.db((tx) => tx.rndsOutbox.count())).toBe(0);
    await w.queue();
    expect(rnds.posts()).toBe(0);
    expect((await w.overview()).counts.total).toBe(0);

    const a = await w.apply(doses[0]!.entitlementId);
    const antes = await w.effects();
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await w.queue()).toMatchObject({ confirmed: 0 });
    expect(await w.db((tx) => tx.rndsOutbox.findMany())).toMatchObject([
      { applicationId: a.id, kind: 'register', status: 'confirmed', attempts: 1 },
    ]);
    expect(rnds.posts()).toBe(1);
    expect(rnds.valid(a.id)).toHaveLength(1);
    expect(await w.effects()).toEqual(antes);
    expect(await w.overview()).toMatchObject({ counts: { total: 1, confirmed: 1 }, environment: 'homologation' });
  });

  it('02. duas vacinas no mesmo atendimento têm um registro cada, com a própria vacina e o próprio lote', async () => {
    await pronto();
    const gripe = await w.vaccine('Influenza trivalente fictícia', '33');
    const doses = await w.sell([
      { itemKind: 'vaccine', itemId: w.sup.vacinaId },
      { itemKind: 'vaccine', itemId: gripe.vaccineId },
    ]);
    const a = await w.apply(doses[0]!.entitlementId);
    const b = await w.apply(doses[1]!.entitlementId);
    expect(await w.queue()).toMatchObject({ confirmed: 2 });
    expect(rnds.documents).toHaveLength(2);
    const rows = [a, b].map((x) => {
      const [doc] = rnds.valid(x.id);
      return [immunization(doc!.bundle).vaccineCode.coding[0]!.code, immunization(doc!.bundle).lotNumber];
    });
    expect(rows).toEqual(
      expect.arrayContaining([
        [HPV, 'LA1'],
        ['33', expect.stringMatching(/^LT/)],
      ]),
    );
    expect(rows[0]).not.toEqual(rows[1]);
    const [da, db] = [await w.detail(a.id), await w.detail(b.id)];
    expect(da.externalId).not.toBe(db.externalId);
    expect((await w.list()).items.map((i) => i.applicationId).sort()).toEqual([a.id, b.id].sort());
  });

  it('03. a criança com responsável financeiro é identificada pelo próprio documento', async () => {
    await w.completeRegistry({ childCns: false });
    await w.enableUnit(w.mcz, CNES.mcz);
    const a = await w.dose();
    await w.queue();
    // Sem o documento dela, nada sai: o da mãe, que pagou, nunca entra no lugar.
    expect(rnds.posts()).toBe(0);
    const falta = await w.detail(a.id);
    expect(falta.item).toMatchObject({
      state: 'missing_data',
      action: 'fix',
      issue: { target: 'patient', targetId: w.familia.filhoId },
    });
    const cns = await w.setChildCns();
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    const [doc] = rnds.valid(a.id);
    expect(composition(doc!.bundle).subject.identifier.value).toBe(cns);
    expect(JSON.stringify(rnds.documents)).not.toContain(w.familia.maeCpf);
    expect(JSON.stringify(rnds.documents)).not.toContain(w.familia.nomeMae);
  });

  it('04. vendida numa unidade e aplicada em outra: vale o CNES e a credencial de quem aplicou', async () => {
    await pronto();
    await w.setCnes(w.rec, CNES.rec);
    await w.enableUnit(w.rec, CNES.rec, '77');
    await w.receive(w.sup.apresentacaoId, w.rec);
    rnds.hits.length = 0;
    const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }], w.mcz);
    const a = await w.apply(dose!.entitlementId, { unitId: w.rec });
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    const [doc] = rnds.valid(a.id);
    expect(composition(doc!.bundle).author[0]!.identifier.value).toBe(CNES.rec);
    expect(doc!.bundle.identifier.system).toMatch(/BRRNDS-77$/);
    expect((await w.list({ unitId: w.rec })).items).toHaveLength(1);
    expect((await w.list({ unitId: w.mcz })).items).toHaveLength(0);

    // A credencial só serve ao CNES autorizado: com outro CNES no cadastro, a unidade para e nada sai.
    await w.setCnes(w.rec, '1112223');
    const [outra] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }], w.mcz);
    const b = await w.apply(outra!.entitlementId, { unitId: w.rec, dose: 'D2' });
    const posts = rnds.posts();
    await w.queue();
    expect(rnds.posts()).toBe(posts);
    const parado = await w.detail(b.id);
    expect(parado).toMatchObject({ channel: 'cnes_mismatch', item: { state: 'waiting_channel' } });
  });

  it('05. lote ausente ou código inválido abre a correção certa, e a fila retoma sozinha depois dela', async () => {
    await pronto();
    // Sem lote não existe aplicação, então também não existe envio.
    const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }]);
    const pedido = await w.applyRequest(dose!.entitlementId);
    expectProblem(
      await w.gerente.post('/applications', { ...pedido, lotId: undefined }, chave()),
      400,
      'validation_failed',
    );
    expect(await w.db((tx) => tx.rndsOutbox.count())).toBe(0);

    // Código do SI-PNI inativo e fabricante sem código: cada um aponta o cadastro que resolve.
    await w.setVaccineCode(w.sup.vacinaId, '68');
    await w.setManufacturer(w.sup.apresentacaoId, null);
    const a = await w.apply(dose!.entitlementId);
    expect(await w.queue()).toMatchObject({ confirmed: 0, failed: 1 });
    expect(rnds.posts()).toBe(0);
    let d = await w.detail(a.id);
    expect(d.item.state).toBe('missing_data');
    expect(d.issues.map((i) => [i.code, i.target, i.targetId])).toEqual([
      ['sipni_code', 'vaccine', w.sup.vacinaId],
      ['manufacturer_code', 'product', w.sup.apresentacaoId],
    ]);
    // Corrigir só um não envia nada; corrigir os dois retoma sem ninguém pedir.
    await w.setVaccineCode(w.sup.vacinaId, HPV);
    await w.queue();
    expect(rnds.posts()).toBe(0);
    await w.setManufacturer(w.sup.apresentacaoId, FABRICANTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    d = await w.detail(a.id);
    expect(d.item.state).toBe('homologated');
    expect(d.events.map((e) => e.title)).toContain('Cadastro corrigido, envio retomado');

    // A RNDS não aceita o lote: quem confere é o responsável técnico, e a fila não insiste.
    rnds.plan.push({ status: 422, body: outcome('ERR1013', 'Lote inválido para a pessoa Fulana') });
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    await w.queue();
    d = await w.detail(b.id);
    expect(d.item).toMatchObject({ state: 'rejected', issue: { code: 'RNDS-LOTE', target: 'responsible' } });
    expect(JSON.stringify(d)).not.toContain('Fulana');
    expect(rnds.posts()).toBe(2);
  });

  it('06a. queda depois do aceite: a consulta acha o registro e a dose não é enviada de novo', async () => {
    await pronto();
    rnds.plan.push('drop');
    const a = await w.dose();
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.posts()).toBe(1);
    expect(rnds.hits.at(-1)!.path).toContain(`/api/identifier?`);
    expect((await w.detail(a.id)).externalId).toBe(rnds.valid(a.id)[0]!.id);

    // A queda e a consulta sem resposta: fica em conferência e só consulta até saber.
    rnds.plan.push('drop');
    rnds.lookupPlan.push('drop', { status: 503 });
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    expect(await state(b.id)).toBe('uncertain');
    expectStatus(await w.resume(b.id, 'check'), 200);
    await w.queue();
    expect(await state(b.id)).toBe('uncertain');
    expectStatus(await w.resume(b.id, 'check'), 200);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.posts()).toBe(2);
    expect(rnds.valid(b.id)).toHaveLength(1);
  });

  it('06b. o pedido que não chegou só sai de novo depois de duas ausências, com intervalo', async () => {
    await pronto();
    rnds.plan.push('lost');
    const a = await w.dose();
    await w.queue();
    expect(await state(a.id)).toBe('uncertain');
    // Pedir para conferir na hora não abre atalho: a segunda ausência precisa do intervalo.
    expectStatus(await w.resume(a.id, 'check'), 200);
    await w.queue();
    expect(rnds.posts()).toBe(1);
    expectProblem(await w.resume(a.id, 'retry'), 409, 'application.official_record_not_retryable');
    await w.advance(11 * MINUTE);
    await w.queue();
    expect(await w.queue()).toMatchObject({ confirmed: 0 });
    expect(rnds.posts()).toBe(2);
    expect(rnds.valid(a.id)).toHaveLength(1);

    // Tempo esgotado e serviço fora do ar também podem ter vindo depois da gravação: consulta, nunca reenvio direto.
    for (const [dose, reply] of [
      ['D2', { status: 503, body: outcome('ERR992', 'Tempo esgotado') }],
      ['D3', { status: 500, body: outcome('ERR905', 'Erro não esperado') }],
    ] as const) {
      rnds.plan.push(reply);
      const posts = rnds.posts();
      const x = await w.dose({ dose });
      await w.queue();
      expect(await state(x.id)).toBe('uncertain');
      await w.queue();
      expect(rnds.posts()).toBe(posts + 1);
    }
  });

  it('06d. a credencial e o cadastro mudam com o resultado incerto: a consulta procura o que saiu', async () => {
    await pronto();
    const requester = () => new URL(rnds.hits.at(-1)!.path, 'https://local.invalid').searchParams.get('system');
    rnds.plan.push('drop');
    rnds.lookupPlan.push('drop');
    const a = await w.dose();
    await w.queue();
    expect(await state(a.id)).toBe('uncertain');
    // Uma credencial nova e outro fabricante no catálogo, antes de o resultado ser conhecido.
    await w.setManufacturer(w.sup.apresentacaoId, '142');
    await w.enableUnit(w.mcz, CNES.mcz, '777');
    expectStatus(await w.resume(a.id, 'check'), 200);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(requester()).toMatch(/-99$/);
    expect(rnds.posts()).toBe(1);
    expect(rnds.valid(a.id)).toHaveLength(1);
    // A versão aceita é a que saiu, e a diferença aparece para quem pode retificar.
    const d = await w.detail(a.id, w.admin);
    expect(d.actions).toContain('replace');
    expect(d.changes).toHaveLength(1);
    const [row] = await w.db((tx) => tx.rndsOutbox.findMany({ where: { applicationId: a.id } }));
    expect(row).toMatchObject({ sentRequesterId: '99', sentSealed: null });
  });

  it('06e. duas filas ao mesmo tempo nunca pegam a mesma dose', async () => {
    await pronto();
    const doses = [];
    for (const dose of ['D1', 'D2', 'D3'] as const) doses.push(await w.dose({ dose }));
    const other = new RndsQueueService(
      ...([
        JobTenantsService,
        TenantDb,
        AuditService,
        ClockService,
        PiiCipher,
        RiaAssembler,
        RNDS_PROVIDER,
        APP_ENV,
      ].map((token) => w.t.app.get(token as never)) as ConstructorParameters<typeof RndsQueueService>),
    );
    const [one, two] = await Promise.all([w.queue(), other.runOnce()]);
    expect(one.confirmed + two.confirmed).toBe(3);
    expect(rnds.posts()).toBe(3);
    for (const d of doses) expect(rnds.valid(d.id)).toHaveLength(1);
  });

  it('06f. pausar a unidade no meio da rodada segura o que ainda não saiu, sem gastar tentativa', async () => {
    await pronto();
    const doses = [await w.dose(), await w.dose({ dose: 'D2' }), await w.dose({ dose: 'D3' })];
    const pausar = () =>
      w.db((tx) => tx.rndsUnitSettings.updateMany({ where: { unitId: w.mcz }, data: { enabled: false } }));
    const provider = w.t.app.get<RndsProvider>(RNDS_PROVIDER);
    const open = provider.open.bind(provider);
    vi.spyOn(provider, 'open').mockImplementationOnce(async (tenantId, unitId) => {
      const session = (await open(tenantId, unitId))!;
      let sent = 0;
      return {
        // A primeira sai; a pausa chega entre a reserva da segunda e o envio dela.
        submit: (input) =>
          session.submit({
            ...input,
            sending: async (x) => {
              sent += 1;
              if (sent === 2) await pausar();
              return input.sending(x);
            },
          }),
      };
    });
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.posts()).toBe(1);
    expect(await state(doses[0]!.id)).toBe('homologated');
    for (const d of doses.slice(1)) expect(await w.detail(d.id)).toMatchObject({ channel: 'off', attempts: 0 });
  });

  it('06c. duplo clique e reinício da fila não duplicam a dose', async () => {
    await pronto();
    const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }]);
    const pedido = await w.applyRequest(dose!.entitlementId);
    const mesmaChave = chave();
    const cliques = await Promise.all([
      w.gerente.post('/applications', pedido, mesmaChave),
      w.gerente.post('/applications', pedido, mesmaChave),
      w.gerente.post('/applications', pedido, chave()),
    ]);
    expect(cliques.filter((r) => r.status === 201).length).toBeGreaterThanOrEqual(1);
    const rows = await w.db((tx) => tx.vaccineApplication.findMany({ where: { entitlementId: dose!.entitlementId } }));
    expect(rows).toHaveLength(1);
    const id = rows[0]!.id;
    expect(await w.db((tx) => tx.rndsOutbox.count({ where: { applicationId: id } }))).toBe(1);

    // O servidor caiu no meio do envio: a RNDS já tem o registro, e a linha ficou presa.
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    const b = await w.dose({ dose: 'D2' });
    rnds.plan.push('drop');
    rnds.lookupPlan.push('drop');
    await w.queue();
    await w.db((tx) =>
      tx.rndsOutbox.updateMany({
        where: { applicationId: b.id },
        data: {
          status: 'processing',
          processingStartedAt: w.t.clock.now(),
          lastErrorCode: null,
          lastErrorMessage: null,
        },
      }),
    );
    // Outra fila não toca no que está em curso; a reserva vencida volta só para consulta.
    await w.queue();
    expect(rnds.posts()).toBe(2);
    await w.advance(11 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(rnds.posts()).toBe(2);
    expect(rnds.valid(b.id)).toHaveLength(1);

    // Confirmada nunca é reenviada, nem pela tela antiga nem pela nova.
    expectProblem(await w.resume(b.id, 'retry'), 409, 'application.official_record_not_retryable');
    expectProblem(await w.resume(b.id, 'check'), 409, 'application.official_record_not_retryable');
    expectProblem(
      await w.gerente.post(`/applications/${b.id}/official-record/retry`, {}, chave()),
      409,
      'application.official_record_not_retryable',
    );
  });

  it('07a. token expirado renova sozinho; acesso recusado e certificado vencido param a unidade com ações próprias', async () => {
    await pronto();
    const tokens = () => rnds.hits.filter((h) => h.path === '/token').length;
    const a = await w.dose();
    // O token venceu no servidor: um novo é pedido e a dose sai, sem virar erro.
    rnds.tokens.clear();
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(tokens()).toBe(1);
    expect(await state(a.id)).toBe('homologated');
    // O token válido é reaproveitado, e o vencido pelo prazo é trocado antes do envio.
    await w.dose({ dose: 'D2' });
    await w.queue();
    expect(tokens()).toBe(1);
    await w.advance(31 * MINUTE);
    const c = await w.dose({ dose: 'D3' });

    // Acesso recusado: nenhuma dose é queimada, e só quem administra a unidade vê a configuração.
    rnds.tokenPlan.push({ status: 401, body: outcome('ERR882', 'Certificado sem credenciamento') });
    const posts = rnds.posts();
    await w.queue();
    expect(rnds.posts()).toBe(posts);
    expect(await w.detail(c.id)).toMatchObject({
      channel: 'access_denied',
      attempts: 0,
      item: { state: 'waiting_channel' },
    });
    expect((await w.detail(c.id)).item.action).toBeNull();
    expect((await w.detail(c.id, w.admin)).item.action).toBe('open_settings');
    // Depois da espera, volta sozinha.
    await w.advance(6 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
  });

  it('07c. o token entra, mas o serviço dos registros recusa a unidade: para, avisa e não insiste na mesma dose', async () => {
    await pronto();
    rnds.plan.push({ status: 403, body: outcome('ERR930', 'Sem autorização para a operação') });
    const d = await w.dose();
    const e = await w.dose({ dose: 'D2' });
    const antes = rnds.posts();
    await w.queue();
    await w.queue();
    expect(rnds.posts()).toBe(antes + 1);
    expect(await w.detail(d.id)).toMatchObject({
      channel: 'access_denied',
      attempts: 0,
      item: { state: 'waiting_channel' },
    });
    await w.advance(6 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await state(e.id)).toBe('homologated');
    await w.advance(5 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await state(d.id)).toBe('homologated');
  });

  it('07b. certificado vencido não chama a RNDS; recusa de dados e indisponibilidade pedem ações diferentes', async () => {
    await w.completeRegistry();
    const validade = new Date(w.t.clock.now().getTime() + 48 * 60 * MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz, '99', validade);
    rnds.hits.length = 0;
    // Recusa de dados: a mensagem é nossa, com o cadastro que resolve, e a fila espera a correção.
    rnds.plan.push({ status: 422, body: outcome('ERR895', `CNS ${w.childCns} não encontrado`) });
    const a = await w.dose();
    expect(await w.queue()).toMatchObject({ failed: 1 });
    const recusada = await w.detail(a.id);
    expect(recusada.item).toMatchObject({
      state: 'rejected',
      action: 'fix',
      issue: { code: 'RNDS-PACIENTE', target: 'patient' },
    });
    expect(JSON.stringify(recusada)).not.toContain(w.childCns);
    await w.advance(24 * 60 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(1);

    // No limite de pedidos, com o prazo que a RNDS pediu: tenta de novo sozinha, sem ninguém corrigir nada, e nenhuma
    // outra dose da unidade fura a espera.
    rnds.plan.push({ status: 429, headers: { 'Retry-After': '1800' } });
    const cns = await w.setChildCns();
    expect(await w.queue()).toMatchObject({ postponed: 1 });
    const espera = await w.detail(a.id);
    expect(espera.item).toMatchObject({ state: 'retrying', issue: { code: 'RNDS-INDISPONIVEL', target: null } });
    expect(espera.item.nextAttemptAt).toBe(new Date(w.t.clock.now().getTime() + 30 * MINUTE).toISOString());
    const outra = await w.dose({ dose: 'D3' });
    await w.advance(29 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(2);
    expect(await state(outra.id)).toBe('queued');
    await w.advance(2 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 2 });
    expect(composition(rnds.valid(a.id)[0]!.bundle).subject.identifier.value).toBe(cns);

    // Certificado vencido: a unidade para sem chamar a RNDS.
    await w.advance(48 * 60 * MINUTE);
    const chamadas = rnds.hits.length;
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    expect(rnds.hits).toHaveLength(chamadas);
    expect(await w.detail(b.id)).toMatchObject({ channel: 'certificate_expired', item: { state: 'waiting_channel' } });
    const o = await w.overview();
    expect(o.units.find((u) => u.id === w.mcz)!.channel).toBe('certificate_expired');
  });

  it('08a. a dose que pode ter saído por outra via fica protegida', async () => {
    await w.completeRegistry();
    const antiga = await w.dose();
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    await w.queue();
    expect(rnds.posts()).toBe(0);
    expect((await w.detail(antiga.id, w.admin)).item).toMatchObject({
      state: 'before_start',
      deadlineAt: null,
      action: 'mark_external',
    });
    expectProblem(await w.resume(antiga.id, 'retry'), 409, 'application.official_record_not_retryable');
    const lote = await w.admin.post(
      '/official-records/external',
      {
        unitId: w.mcz,
        applicationIds: [antiga.id],
        reason: 'Registrada pelo sistema anterior (fictício)',
        confirm: true,
      },
      chave(),
    );
    expectStatus(lote, 200);
    expect(lote.body).toEqual({ marked: 1, skipped: 0 });
    await w.queue();
    expect(rnds.posts()).toBe(0);
    expect(await state(antiga.id)).toBe('external');
    expectProblem(await w.decide(antiga.id, { decision: 'release' }), 409, 'official_record.not_allowed');

    // A RNDS diz que já tem um registro igual, sem vínculo com o nosso: para e pede a conferência.
    rnds.plan.push({ status: 422, body: outcome('ERR866', 'Registro já existe') });
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    expect((await w.detail(b.id, w.admin)).item).toMatchObject({ state: 'duplicate', action: 'mark_external' });
    await w.advance(60 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(1);
    // Estornar a que saiu por outra via não cria exclusão remota.
    expectStatus(
      await w.admin.post(`/applications/${antiga.id}/reversal`, { reason: 'Lançamento fictício errado' }, chave()),
      200,
    );
    expect(await w.db((tx) => tx.rndsOutbox.count({ where: { applicationId: antiga.id, kind: 'cancel' } }))).toBe(0);
  });

  it('08b. a retificação substitui uma vez, com motivo, e guarda todas as versões', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const v1 = (await w.detail(a.id, w.admin)).externalId;
    // Sem mudança, não há o que retificar; sem permissão, ninguém retifica.
    expectProblem(await w.decide(a.id, { decision: 'replace' }), 422, 'official_record.nothing_to_replace');
    await w.setManufacturer(w.sup.apresentacaoId, '142');
    let d = await w.detail(a.id, w.admin);
    expect(d.actions).toContain('replace');
    expect(d.changes).toHaveLength(1);
    expect(d.item.action).toBeNull();
    await w.queue();
    expect(rnds.posts()).toBe(1);
    expectProblem(
      await w.admin.post(`/official-records/applications/${a.id}/decision`, { decision: 'replace' }, chave()),
      400,
      'validation_failed',
    );
    const antes = await w.effects();
    expectStatus(await w.decide(a.id, { decision: 'replace' }), 200);
    expect(await state(a.id)).toBe('replacing');
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await w.effects()).toEqual(antes);
    const [atual] = rnds.valid(a.id);
    expect(composition(atual!.bundle).relatesTo).toEqual([
      { code: 'replaces', targetReference: { reference: `Composition/${v1!}` } },
    ]);
    expect(atual!.localId).toBe(a.id);
    expect(immunization(atual!.bundle).manufacturer.identifier.value).toBe('142');
    d = await w.detail(a.id, w.admin);
    expect(d.versions).toMatchObject([
      { number: 1, externalId: v1, status: 'replaced', replacesExternalId: null, reason: null },
      { number: 2, externalId: atual!.id, status: 'current', replacesExternalId: v1 },
    ]);
    expect(d.versions[1]!.reason).toBe('Conferência do registro fictício');
    // A RNDS aceita uma substituição por registro.
    await w.setManufacturer(w.sup.apresentacaoId, FABRICANTE);
    expect((await w.detail(a.id, w.admin)).actions).not.toContain('replace');
    expectProblem(await w.decide(a.id, { decision: 'replace' }), 409, 'official_record.already_replaced');
    expect(rnds.posts()).toBe(2);
  });

  it('08c. o estorno não apaga nada na RNDS sozinho: a exclusão espera a decisão de uma pessoa', async () => {
    await pronto();
    const a = await w.dose();
    const b = await w.dose({ dose: 'D2' });
    await w.queue();
    for (const x of [a, b])
      expectStatus(
        await w.admin.post(
          `/applications/${x.id}/reversal`,
          { reason: 'Registro na pessoa errada (fictício)' },
          chave(),
        ),
        200,
      );
    await w.advance(60 * MINUTE);
    await w.queue();
    const exclusoes = () => rnds.hits.filter((h) => h.method === 'DELETE').length;
    expect(exclusoes()).toBe(0);
    expect((await w.detail(a.id, w.admin)).item).toMatchObject({
      state: 'exclusion_decision',
      action: 'decide_exclusion',
    });
    expectStatus(await w.decide(a.id, { decision: 'exclude', cause: 'wrong_patient' }), 200);
    expectStatus(await w.decide(b.id, { decision: 'keep' }), 200);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(exclusoes()).toBe(1);
    expect(rnds.valid(a.id)).toHaveLength(0);
    expect(rnds.valid(b.id)).toHaveLength(1);
    const d = await w.detail(a.id, w.admin);
    expect(d.item.state).toBe('excluded');
    expect(d.versions).toMatchObject([{ number: 1, status: 'excluded' }]);
    expect(await state(b.id)).toBe('kept');
  });

  it('08d. a exclusão sem resposta se resolve pela consulta; a recusada deixa desistir', async () => {
    await pronto();
    const estornar = async (id: string) => {
      const reason = 'Registro na pessoa errada (fictício)';
      expectStatus(await w.admin.post(`/applications/${id}/reversal`, { reason }, chave()), 200);
    };
    const [a, b, c] = [await w.dose(), await w.dose({ dose: 'D2' }), await w.dose({ dose: 'D3' })];
    await w.queue();
    for (const x of [a, b, c]) await estornar(x.id);
    const excluir = { decision: 'exclude', cause: 'wrong_patient' };

    // A conexão caiu, e a consulta não mostra mais nada com o identificador: duas respostas iguais encerram.
    expectStatus(await w.decide(a.id, excluir), 200);
    rnds.plan.push('drop');
    rnds.lookupPlan.push({ status: 200, body: [] }, { status: 200, body: [] });
    await w.queue();
    expect(await state(a.id)).toBe('uncertain');
    await w.advance(11 * MINUTE);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await state(a.id)).toBe('excluded');

    // Já excluída (410) também encerra.
    rnds.documents.find((x) => x.localId === b.id)!.status = 'entered-in-error';
    expectStatus(await w.decide(b.id, excluir), 200);
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await state(b.id)).toBe('excluded');

    // A RNDS recusou, e o registro continua lá: a pessoa pode desistir, com motivo.
    expectStatus(await w.decide(c.id, excluir), 200);
    rnds.plan.push({ status: 403, body: outcome('ERR826', 'Sem autorização para excluir') });
    await w.queue();
    let d = await w.detail(c.id, w.admin);
    expect(d.item.state).toBe('rejected');
    expect(d.actions).toEqual(expect.arrayContaining(['retry', 'keep_record']));
    expectStatus(await w.decide(c.id, { decision: 'keep' }), 200);
    d = await w.detail(c.id, w.admin);
    expect(d.item.state).toBe('kept');
    expect(rnds.valid(c.id)).toHaveLength(1);
    expect(d.events.filter((e) => e.kind === 'decision')).toHaveLength(2);
  });

  it('08e. a retificação recusada deixa desistir, e a dose volta a confirmada; estornar no incerto não perde a exclusão', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    await w.setManufacturer(w.sup.apresentacaoId, '142');
    expectStatus(await w.decide(a.id, { decision: 'replace' }), 200);
    rnds.plan.push({ status: 422, body: outcome('ERR872', 'Substituição inválida') });
    await w.queue();
    expect((await w.detail(a.id, w.admin)).actions).toEqual(expect.arrayContaining(['retry', 'keep_record']));
    expectStatus(await w.decide(a.id, { decision: 'keep' }), 200);
    expect(await state(a.id)).toBe('homologated');
    expect(rnds.valid(a.id)).toHaveLength(1);

    // Estornada com o resultado incerto: uma ausência só não encerra; achada, espera a decisão da exclusão.
    const incerta = async (dose: 'D2' | 'D3', como: 'lost' | 'drop') => {
      rnds.plan.push(como);
      rnds.lookupPlan.push('drop');
      const x = await w.dose({ dose });
      await w.queue();
      const reason = 'Lançamento errado (fictício)';
      expectStatus(await w.admin.post(`/applications/${x.id}/reversal`, { reason }, chave()), 200);
      expectStatus(await w.resume(x.id, 'check'), 200);
      await w.queue();
      return x;
    };
    const perdida = await incerta('D2', 'lost');
    expect(await state(perdida.id)).toBe('uncertain');
    await w.advance(11 * MINUTE);
    await w.queue();
    expect(await state(perdida.id)).toBe('not_sent');
    const gravada = await incerta('D3', 'drop');
    expect(await state(gravada.id)).toBe('exclusion_decision');
  });

  it('08f. estornada e aplicada de novo, a mesma dose nunca fica duas vezes na RNDS sem a decisão de uma pessoa', async () => {
    await pronto();
    const estornar = async (id: string) =>
      expectStatus(
        await w.admin.post(`/applications/${id}/reversal`, { reason: 'Lote trocado (fictício)' }, chave()),
        200,
      );
    const doses = await w.sell(Array.from({ length: 5 }, () => ({ itemKind: 'vaccine', itemId: w.sup.vacinaId })));

    // Confirmada, estornada e aplicada de novo: o registro novo espera o anterior sair.
    const a1 = await w.apply(doses[0]!.entitlementId);
    await w.queue();
    await estornar(a1.id);
    const a2 = await w.apply(doses[0]!.entitlementId);
    await w.advance(60 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(1);
    const d = await w.detail(a2.id, w.admin);
    expect(d).toMatchObject({ previousApplicationId: a1.id, item: { state: 'previous_record' } });
    expect(d.actions).toEqual(['mark_external', 'release']);
    expectProblem(await w.resume(a2.id, 'retry'), 409, 'application.official_record_not_retryable');
    // Excluído o anterior, o novo sai sozinho.
    expectStatus(await w.decide(a1.id, { decision: 'exclude', cause: 'duplicate' }), 200);
    await w.queue();
    await w.queue();
    expect(rnds.valid(a1.id)).toHaveLength(0);
    expect(rnds.valid(a2.id)).toHaveLength(1);
    expect(await state(a2.id)).toBe('homologated');

    // Mantido o anterior, o novo continua parado: vale o que já está lá, ou alguém libera com motivo.
    const b1 = await w.apply(doses[1]!.entitlementId, { dose: 'D2' });
    await w.queue();
    await estornar(b1.id);
    const b2 = await w.apply(doses[1]!.entitlementId, { dose: 'D2' });
    expectStatus(await w.decide(b1.id, { decision: 'keep' }), 200);
    await w.queue();
    expect(await state(b2.id)).toBe('previous_record');
    expectStatus(await w.decide(b2.id, { decision: 'external' }), 200);
    await w.queue();
    expect(rnds.valid(b2.id)).toHaveLength(0);
    expect(await state(b2.id)).toBe('external');

    // Resultado incerto: só a consulta diz se o anterior chegou. Não chegou: o novo sai. Chegou: o novo espera.
    for (const [n, dose, falha] of [
      [2, 'D3', 'lost'],
      [3, 'D2', 'drop'],
    ] as const) {
      const c1 = await w.apply(doses[n]!.entitlementId, { dose });
      rnds.plan.push(falha);
      if (falha === 'drop') rnds.lookupPlan.push({ status: 503 });
      await w.queue();
      expect(await state(c1.id)).toBe('uncertain');
      await estornar(c1.id);
      const c2 = await w.apply(doses[n]!.entitlementId, { dose });
      expect(await state(c2.id)).toBe('previous_record');
      for (let i = 0; i < 4; i += 1) {
        await w.advance(11 * MINUTE);
        await w.queue();
      }
      const chegou = falha === 'drop';
      expect([rnds.valid(c1.id).length, rnds.valid(c2.id).length]).toEqual(chegou ? [1, 0] : [0, 1]);
      expect(await state(c1.id)).toBe(chegou ? 'exclusion_decision' : 'not_sent');
      expect(await state(c2.id)).toBe(chegou ? 'previous_record' : 'homologated');
    }

    // Registrada por outra via, estornada e aplicada de novo: quem sabe do outro sistema é uma pessoa.
    await w.db((tx) => tx.rndsUnitSettings.updateMany({ where: { unitId: w.mcz }, data: { enabled: false } }));
    const e1 = await w.apply(doses[4]!.entitlementId, { dose: 'D2' });
    expectStatus(await w.decide(e1.id, { decision: 'external' }), 200);
    await estornar(e1.id);
    const e2 = await w.apply(doses[4]!.entitlementId, { dose: 'D2' });
    expect(await state(e2.id)).toBe('previous_record');
    expectStatus(await w.decide(e2.id, { decision: 'release' }), 200);
    expect(await state(e2.id)).not.toBe('previous_record');
  });

  it('08g. estornada antes do início do envio e aplicada depois: o sistema anterior pode tê-la registrado, e ela espera', async () => {
    await w.completeRegistry();
    const [dose, outra] = await w.sell([
      { itemKind: 'vaccine', itemId: w.sup.vacinaId },
      { itemKind: 'vaccine', itemId: w.sup.vacinaId },
    ]);
    const antiga = await w.apply(dose!.entitlementId);
    expectStatus(
      await w.admin.post(`/applications/${antiga.id}/reversal`, { reason: 'Lote trocado (fictício)' }, chave()),
      200,
    );
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    await w.advance(MINUTE);
    const nova = await w.apply(dose!.entitlementId);
    // A de outra dose, sem passado, sai na mesma rodada.
    const livre = await w.apply(outra!.entitlementId, { dose: 'D2' });
    await w.queue();
    expect(rnds.valid(nova.id)).toHaveLength(0);
    expect(rnds.valid(livre.id)).toHaveLength(1);
    expect(await w.detail(nova.id)).toMatchObject({
      previousApplicationId: antiga.id,
      item: { state: 'previous_record' },
    });
    expectStatus(await w.decide(nova.id, { decision: 'release' }), 200);
    await w.queue();
    expect(rnds.valid(nova.id)).toHaveLength(1);
  });

  it('08h. o registro corrigido na Central espera a decisão sobre o anterior e leva a resposta clínica já corrigida', async () => {
    await pronto();
    const corrigir = async (a: { id: string; lot: { id: string }; site: string; applied: { at: string } }) => {
      const res = await w.admin.post(
        `/applications/${a.id}/rectification`,
        { lotId: a.lot.id, dose: 'D2', site: a.site, appliedAt: a.applied.at, reason: 'Era a segunda dose (fictício)' },
        chave(),
      );
      expectStatus(res, 201);
      return VaccineApplicationSchema.parse(res.body).id;
    };

    // Ainda na fila: só o registro certo sai, uma vez.
    const naFila = await w.dose();
    const certa = await corrigir(naFila);
    expect(await w.queue()).toMatchObject({ confirmed: 1, failed: 0 });
    expect(await state(naFila.id)).toBe('not_sent');
    expect([rnds.valid(naFila.id).length, rnds.valid(certa).length]).toEqual([0, 1]);

    // Já aceita e retificada na RNDS: a correção não manda outra dose nem apaga a anterior sozinha.
    const aceita = await w.dose();
    await w.queue();
    const ria = { group: '001801', maternal: '2' };
    expectStatus(await w.decide(aceita.id, { decision: 'replace', ria }), 200);
    await w.queue();
    const antes = rnds.posts();
    const nova = await corrigir(aceita);
    await w.advance(60 * MINUTE);
    await w.queue();
    expect(rnds.posts()).toBe(antes);
    expect(await state(aceita.id)).toBe('exclusion_decision');
    const d = await w.detail(nova, w.admin);
    expect(d).toMatchObject({ previousApplicationId: aceita.id, item: { state: 'previous_record' } });

    // Excluído o anterior por decisão de uma pessoa, o certo sai com a resposta que a retificação já tinha corrigido.
    expectStatus(await w.decide(aceita.id, { decision: 'exclude', cause: 'duplicate' }), 200);
    await w.queue();
    await w.queue();
    expect(rnds.valid(aceita.id)).toHaveLength(0);
    const [doc] = rnds.valid(nova);
    expect(JSON.stringify(doc!.bundle)).toContain(ria.group);
    expect(await state(nova)).toBe('homologated');
  });

  it('08i. a correção na Central não leva a resposta recusada nem perde a dose registrada por outra via', async () => {
    const corrigir = async (a: { id: string; lot: { id: string }; site: string; applied: { at: string } }) => {
      const res = await w.admin.post(
        `/applications/${a.id}/rectification`,
        { lotId: a.lot.id, dose: 'D2', site: a.site, appliedAt: a.applied.at, reason: 'Era a segunda dose (fictício)' },
        chave(),
      );
      expectStatus(res, 201);
      return VaccineApplicationSchema.parse(res.body).id;
    };
    // Registrada pelo outro sistema: o registro certo aparece na lista e espera uma pessoa.
    await w.completeRegistry();
    const fora = await w.dose();
    expectStatus(await w.decide(fora.id, { decision: 'external' }), 200);
    const d = await w.detail(await corrigir(fora), w.admin);
    expect(d).toMatchObject({ previousApplicationId: fora.id, item: { state: 'previous_record' } });
    expect(d.actions).toEqual(['mark_external', 'release']);

    // Retificação recusada e abandonada: vale a resposta que a RNDS já tinha aceitado.
    await w.enableUnit(w.mcz, CNES.mcz);
    const aceita = await w.dose();
    await w.queue();
    const recusada = { group: '001801', maternal: '2' };
    expectStatus(await w.decide(aceita.id, { decision: 'replace', ria: recusada }), 200);
    rnds.plan.push({ status: 422, body: outcome('ERR872', 'Substituição inválida') });
    await w.queue();
    expectStatus(await w.decide(aceita.id, { decision: 'keep' }), 200);
    // Desde o ADR-0072, a correção sai como a retificação oficial do mesmo registro, sem exclusão.
    const certa = await corrigir(aceita);
    await w.queue();
    expect(rnds.valid(certa)).toHaveLength(0);
    expect(rnds.hits.filter((h) => h.method === 'DELETE')).toHaveLength(0);
    const documento = JSON.stringify(rnds.valid(aceita.id)[0]!.bundle);
    expect(documento).toContain('000210');
    expect(documento).not.toContain(recusada.group);
  });

  it('08j. a retificação que troca o CNS e perde a resposta não deixa a exclusão falsa nem a dose em dobro', async () => {
    await pronto();
    const retificar = async (...consulta: { status: number }[]) => {
      const [dose] = await w.sell([{ itemKind: 'vaccine', itemId: w.sup.vacinaId }]);
      const a = await w.apply(dose!.entitlementId);
      await w.queue();
      await w.setChildCns();
      expectStatus(await w.decide(a.id, { decision: 'replace' }), 200);
      rnds.plan.push('drop');
      rnds.lookupPlan.push(...consulta);
      await w.queue();
      return { a, entitlementId: dose!.entitlementId };
    };
    const refazer = async (x: { a: { id: string }; entitlementId: string }) => {
      const reason = 'Lançamento errado (fictício)';
      expectStatus(await w.admin.post(`/applications/${x.a.id}/reversal`, { reason }, chave()), 200);
      const b = await w.apply(x.entitlementId, { dose: 'D2' });
      expectStatus(await w.decide(x.a.id, { decision: 'exclude', cause: 'duplicate' }), 200);
      for (let i = 0; i < 4; i += 1) {
        await w.advance(11 * MINUTE);
        await w.queue();
      }
      return [rnds.valid(x.a.id).length, rnds.valid(b.id).length];
    };
    // O registro substituído saiu com o CNS antigo: ele não faz a retificação parecer de outra pessoa.
    const x = await retificar();
    expect(await state(x.a.id)).toBe('homologated');
    expect(await refazer(x)).toEqual([0, 1]);

    // O CNS mudou outra vez com a retificação em dúvida: o 410 do registro antigo não prova a exclusão, e o novo espera.
    const y = await retificar({ status: 503 });
    await w.setChildCns();
    await w.advance(11 * MINUTE);
    await w.queue();
    expect(await state(y.a.id)).toBe('duplicate');
    expect(await refazer(y)).toEqual([1, 0]);
    expect(await state(y.a.id)).toBe('uncertain');
  });

  it('09. sem permissão na unidade, nada aparece; homologação e produção não dividem fila nem resultado', async () => {
    await pronto();
    const a = await w.dose();
    await w.queue();
    const b = await w.dose({ dose: 'D2' });

    // Produção na mesma base: não vê o que foi confirmado em homologação e não envia sem a credencial dela.
    w.t.env.RNDS_ENVIRONMENT = 'production';
    const posts = rnds.posts();
    await w.queue();
    expect(rnds.posts()).toBe(posts);
    const producao = await w.overview();
    expect(producao).toMatchObject({
      environment: 'production',
      lastConfirmedAt: null,
      counts: { confirmed: 0, total: 1 },
    });
    expect(producao.units.find((u) => u.id === w.mcz)!.channel).toBe('not_configured');
    expect((await w.list()).items.map((i) => i.applicationId)).toEqual([b.id]);
    expectProblem(await w.gerente.get(`/official-records/applications/${a.id}`), 404, 'resource.not_found');
    // Com a credencial de produção, sai só o que nunca foi para a homologação, e cada ambiente guarda o seu.
    await w.enableUnit(w.mcz, CNES.mcz, '55');
    const c = await w.dose({ dose: 'D3' });
    expect(await w.queue()).toMatchObject({ confirmed: 1 });
    expect(await state(c.id)).toBe('confirmed');
    expect(rnds.valid(c.id)).toHaveLength(1);
    expect(await w.db((tx) => tx.rndsUnitSettings.count({ where: { unitId: w.mcz } }))).toBe(2);
    expect((await w.detail(c.id)).versions).toMatchObject([{ environment: 'production' }]);
    w.t.env.RNDS_ENVIRONMENT = 'homologation';
    expect((await w.overview()).counts).toMatchObject({ confirmed: 1, total: 2 });
    expectProblem(await w.gerente.get(`/official-records/applications/${c.id}`), 404, 'resource.not_found');

    // Só quem administra unidades configura, e sem segredo na resposta.
    expectProblem(await w.gerente.get('/official-records/settings'), 403, 'access.forbidden');
    const configuracao = await w.admin.get('/official-records/settings');
    expectStatus(configuracao, 200);
    expect(JSON.stringify(configuracao.body)).not.toMatch(/PRIVATE KEY|senha-sintetica|token-ficticio|pfx/i);

    // O gerente perde o vínculo com a unidade: a lista, o resumo, o detalhe e as ações somem para ele.
    await w.db((tx) => tx.membership.deleteMany({ where: { userId: w.net.manager.id, unitId: w.mcz } }));
    expect((await w.list()).items).toEqual([]);
    expect((await w.overview()).counts.total).toBe(0);
    expectProblem(
      await w.gerente.post('/official-records/applications/search', { unitId: w.mcz }),
      400,
      'validation_failed',
    );
    expectProblem(await w.gerente.get(`/official-records/applications/${a.id}`), 404, 'resource.not_found');
    expectProblem(await w.resume(b.id, 'retry'), 404, 'resource.not_found');
    expectProblem(await w.decide(b.id, { decision: 'external' }, w.gerente), 404, 'resource.not_found');
  });

  it('10. as linhas antigas são preservadas, nada é reenviado sozinho e os totais batem com a base', async () => {
    await w.completeRegistry();
    // Como a base estava antes desta versão: linhas sem evento, versão, decisão nem impressão digital do conteúdo.
    const antigas = [];
    for (const dose of ['D1', 'D2', 'D3'] as const) antigas.push(await w.dose({ dose }));
    const at = w.t.clock.now();
    const set = (id: string, data: object) =>
      w.db((tx) => tx.rndsOutbox.updateMany({ where: { applicationId: id }, data }));
    await set(antigas[0]!.id, {
      status: 'confirmed',
      environment: 'homologation',
      externalId: 'ANTIGO-1',
      confirmedAt: at,
      attempts: 1,
    });
    await set(antigas[1]!.id, {
      status: 'error',
      lastErrorCode: 'RNDS-CREDENCIAMENTO',
      lastErrorMessage: 'Credencial ausente',
      attempts: 1,
    });
    const antes = await w.db((tx) => tx.rndsOutbox.findMany({ orderBy: { id: 'asc' } }));
    await w.advance(MINUTE);
    await w.enableUnit(w.mcz, CNES.mcz);
    for (let i = 0; i < 3; i += 1) await w.queue();
    expect(rnds.posts()).toBe(0);
    const depois = await w.db((tx) => tx.rndsOutbox.findMany({ orderBy: { id: 'asc' } }));
    expect(depois.map((r) => [r.id, r.externalId, r.attempts])).toEqual(
      antes.map((r) => [r.id, r.externalId, r.attempts]),
    );
    expect(await state(antigas[0]!.id)).toBe('homologated');
    expect((await w.detail(antigas[0]!.id)).events.at(-1)).toMatchObject({ kind: 'confirmed' });
    expect(await state(antigas[1]!.id)).toBe('before_start');
    expect(await state(antigas[2]!.id)).toBe('before_start');

    // Os totais: aplicações distintas, iguais à base, em cada filtro e somando os grupos.
    const o = await w.overview();
    const base = await w.db((tx) => tx.vaccineApplication.count());
    expect(o.counts.total).toBe(base);
    const { total, ...grupos } = o.counts;
    expect(Object.values(grupos).reduce((s, n) => s + n, 0)).toBe(total);
    for (const [group, n] of Object.entries(grupos)) {
      if (group === 'closed') continue;
      const { items } = await w.list({ group, limit: 100 });
      expect(items, group).toHaveLength(n);
    }
    // A paginação percorre todos, sem repetir nem pular.
    const vistos: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<RndsWorld['list']>> = await w.list({ limit: 1, ...(cursor ? { cursor } : {}) });
      vistos.push(...page.items.map((i) => i.applicationId));
      cursor = page.nextCursor;
    } while (cursor);
    expect(vistos.sort()).toEqual(antigas.map((a) => a.id).sort());
    // Os filtros valem para a lista e para o resumo.
    const filtro = { search: 'joana isolamento', from: at.toISOString().slice(0, 10) };
    expect((await w.overview({ search: 'joana isolamento' })).counts.total).toBe(3);
    expect((await w.list({ search: 'LA1' })).items).toHaveLength(3);
    expect((await w.list({ ...filtro, vaccineId: w.sup.vacinaId })).items.length).toBeLessThanOrEqual(3);
    expect((await w.list({ search: 'ninguém com esse nome' })).items).toEqual([]);
  });
});
