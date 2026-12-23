import { addDays, localDateTimeOf, VaccinationPeopleSchema, VaccinationPersonViewSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectProblem, expectStatus } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { cpfValido } from '../support/patients.js';
import { divergencias, receberLote, relogioDaAgenda, soUnidade, venderDoses } from '../appointments/support.js';
import { abrirAgenda, type Central, montarCentral } from './support.js';

/** Central de Vacinação (ADR-0068): a fila, os números, a busca e o que cada perfil vê (sl_*_test). */
describe('Central de Vacinação: fila, busca, contagens e perfis', () => {
  let owner: PrismaClient;
  let c: Central;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner, { clock: relogioDaAgenda() });
    await abrirAgenda(c);
  }, 60_000);
  afterEach(() => c.fechar());
  afterAll(() => owner.$disconnect());

  const vender = (beneficiarioId: string, quantidade = 1, intent = 'scheduled') =>
    venderDoses(c.admin, c.unidade, {
      vacinaId: c.sup.vacinaId,
      beneficiarioId,
      pagadorId: beneficiarioId,
      quantidade,
      intent,
    });

  it('cenário 01: fila vazia, busca sem resultado e dose fora da primeira página, que a busca acha no servidor', async () => {
    // Vazia de verdade: nada para hoje, e as contagens dizem onde há doses.
    const hoje = await c.fila(c.gerente, { unitId: c.unidade });
    expect(hoje.items).toEqual([]);
    expect(hoje.counts!.period).toMatchObject({ today: 0, undated: 2, all: 2 });
    // Sem resultado: 200 com a lista vazia e as contagens da busca (a tela diferencia de "fila vazia").
    const nada = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', search: 'Ninguém com este nome' });
    expect(nada).toMatchObject({ items: [], nextCursor: null, counts: { status: { open: 0 } }, elsewhere: [] });
    // Filtro errado é erro, e não lista vazia.
    expectProblem(
      await c.gerente.post('/vaccination-center/doses/query', { unitId: c.unidade, period: 'range' }),
      400,
      'validation_failed',
    );

    const nomes = ['Álvaro Conceição', 'Beatriz Ávila', 'Célia Araújo', 'Zuleica Última'];
    const cpf = cpfValido();
    const pessoas: string[] = [];
    for (const [i, fullName] of nomes.entries())
      pessoas.push(await c.pessoa({ fullName: `${fullName} Teste`, ...(i === 3 ? { cpf } : {}) }));
    for (const p of pessoas) await vender(p);
    const pagina = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', limit: 2 });
    expect(pagina.items).toHaveLength(2);
    expect(pagina.items.map((i) => i.patient!.personId)).not.toContain(pessoas[3]);
    // As páginas seguintes trazem o resto, uma vez cada, sem repetir as contagens.
    const vistos = pagina.items.map((i) => i.entitlementId);
    for (let cursor = pagina.nextCursor; cursor;) {
      const p = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', limit: 2, cursor });
      expect(p.counts).toBeNull();
      vistos.push(...p.items.map((i) => i.entitlementId));
      cursor = p.nextCursor;
    }
    expect(vistos).toHaveLength(6);
    expect(new Set(vistos).size).toBe(6);

    const achar = async (search: string) =>
      (await c.fila(c.gerente, { unitId: c.unidade, period: 'all', limit: 2, search })).items.map(
        (i) => i.patient!.personId,
      );
    expect(await achar('zuleica ultima')).toEqual([pessoas[3]]);
    expect(await achar('alvaro conceicao')).toEqual([pessoas[0]]);
    expect(await achar('Álvaro CONCEIÇÃO')).toEqual([pessoas[0]]);
    expect(await achar(cpf)).toEqual([pessoas[3]]);
    const codigo = (await c.fila(c.gerente, { unitId: c.unidade, period: 'all', search: 'zuleica' })).items[0]!.patient!
      .code;
    expect(await achar(codigo)).toEqual([pessoas[3]]);
    // O CPF nunca volta na resposta, nem para quem procurou por ele.
    expect(JSON.stringify(c.gerente.responses.map((r) => r.res.body as unknown))).not.toContain(cpf);
    // A busca pelo CPF fica na auditoria, sem o número.
    const buscas = await c.db((tx) =>
      tx.auditEvent.findMany({ where: { action: 'patient.searched' }, select: { changes: true } }),
    );
    expect(buscas.length).toBeGreaterThan(0);
    expect(JSON.stringify(buscas)).not.toContain(cpf);
  });

  it('cenário 02: pacote de 3 doses são 3 doses; agendar não cria a 4ª e aplicar a 1ª deixa 2 e baixa uma vez', async () => {
    const pessoa = await c.pessoa({ fullName: 'Pacote Fictício Um' });
    const lote = await receberLote(c.admin, c.sup, c.unidade, {
      lote: 'CENTRAL02',
      validade: addDays(c.ag.hoje(), 90),
      doses: 10,
      hoje: c.ag.hoje(),
    });
    const { vendaId, direitos } = await c.venderPacote({ pessoaId: pessoa, doses: 3 });
    // Confirmar a mesma venda de novo não cria doses.
    const venda = (await c.admin.get(`/sales/${vendaId}`, soUnidade(c.unidade))).body as { version: number };
    const denovo = await c.admin.post(
      `/sales/${vendaId}/confirm`,
      { version: venda.version },
      {
        headers: { 'Idempotency-Key': crypto.randomUUID(), 'X-Unit-Id': c.unidade },
      },
    );
    expect(denovo.status).toBeGreaterThanOrEqual(400);
    const doPaciente = () => c.fila(c.gerente, { unitId: c.unidade, period: 'all', personId: pessoa });
    let fila = await doPaciente();
    expect(fila.items.map((i) => [i.number, i.count])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(fila.items[0]!.packageBalance).toEqual({ total: 3, applied: 0, open: 3, cancelled: 0 });
    expect(fila.items.map((i) => i.undatedReason)).toEqual(['ready', 'after_previous', 'after_previous']);

    await c.agendar(pessoa, [direitos[0]!], c.ag.horario(0, '14:00'));
    fila = await doPaciente();
    expect(fila.items).toHaveLength(3);
    expect(fila.counts!.status).toEqual({ open: 3, reserved: 1, scheduled: 1, unscheduled: 2 });
    expect(await c.db((tx) => tx.doseEntitlement.count({ where: { saleId: vendaId } }))).toBe(3);

    const antes = await c.estoque(lote);
    expect(antes).toMatchObject({ onHand: 10, reserved: 1 });
    const aplicada = await c.aplicar(c.gerente, direitos[0]!, { lotId: lote });
    fila = await doPaciente();
    expect(fila.items.map((i) => i.number)).toEqual([2, 3]);
    expect(fila.items[0]!.packageBalance).toEqual({ total: 3, applied: 1, open: 2, cancelled: 0 });
    // A 2ª ganhou data pelo intervalo do pacote; a 3ª espera a 2ª.
    // (A hora da aplicação é a do banco, e o relógio da agenda está à frente.)
    const aplicadaEm = localDateTimeOf(new Date(aplicada.applied.at), c.ag.tz).date;
    expect(fila.items[0]).toMatchObject({ day: addDays(aplicadaEm, 30), dayBasis: 'interval' });
    expect(fila.items[1]).toMatchObject({ day: null, undatedReason: 'after_previous' });
    expect(await c.estoque(lote)).toMatchObject({ onHand: 9, reserved: 0 });
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
    // Aplicar de novo a mesma dose: recusado, sem segundo consumo.
    const repetida = await c.gerente.get(
      `/applications/options?unitId=${c.unidade}&entitlementId=${direitos[0]!}`,
      soUnidade(c.unidade),
    );
    expect(repetida.status).toBe(409);
    expect((await c.estoque(lote)).onHand).toBe(9);
  });

  it('cenário 03: a dose paga, reservada e agendada aparece uma vez, responde a cada filtro e soma igual em toda parte', async () => {
    const pessoa = await c.pessoa({ fullName: 'Dose Única Fictícia' });
    await receberLote(c.admin, c.sup, c.unidade, {
      lote: 'CENTRAL03',
      validade: addDays(c.ag.hoje(), 60),
      doses: 5,
      hoje: c.ag.hoje(),
    });
    const { direitos } = await c.venderPacote({ pessoaId: pessoa, doses: 1, intervalo: null });
    await c.agendar(pessoa, direitos, c.ag.horario(0, '15:00'));
    const id = direitos[0]!;
    const acha = async (filtros: Record<string, unknown>) =>
      (await c.fila(c.gerente, { unitId: c.unidade, ...filtros })).items.filter((i) => i.entitlementId === id).length;
    expect(await acha({ period: 'all' })).toBe(1);
    expect(await acha({ period: 'today' })).toBe(1);
    expect(await acha({ status: 'scheduled' })).toBe(1);
    expect(await acha({ status: 'reserved' })).toBe(1);
    expect(await acha({ status: 'unscheduled', period: 'all' })).toBe(0);
    expect(await acha({ payment: 'paid' })).toBe(1);
    expect(await acha({ payment: 'unpaid', period: 'all' })).toBe(0);
    expect(await acha({ origin: 'package' })).toBe(1);
    expect(await acha({ origin: 'single', period: 'all' })).toBe(0);
    expect(await acha({ lot: 'central03' })).toBe(1);
    expect(await acha({ lot: 'outro lote' })).toBe(0);
    expect(await acha({ vaccineId: c.sup.vacinaId, payment: 'paid', status: 'reserved', lot: 'CENTRAL03' })).toBe(1);

    // As contagens fecham com as listas, e o começo da Central usa a mesma regra.
    const tudo = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', limit: 100 });
    const { status, period } = tudo.counts!;
    expect(status.open).toBe(tudo.items.length);
    expect(status.scheduled + status.unscheduled).toBe(status.open);
    expect(status.reserved).toBeLessThanOrEqual(status.scheduled);
    expect(period.today + period.previous + period.undated + period.next).toBe(period.all);
    let resumo = await c.resumo(c.gerente);
    expect(resumo.status).toEqual(status);
    expect(resumo.period).toEqual(period);
    const pagas = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', payment: 'paid', limit: 100 });
    expect(resumo.indicators).toMatchObject({ waiting: 0, appliedToday: 0, paidNotApplied: pagas.items.length });

    // Aplicada: sai da fila, entra no histórico e nos números, uma vez.
    await c.aplicar(c.gerente, id);
    expect(await acha({ period: 'all' })).toBe(0);
    // A hora da aplicação é a do banco: o relógio da agenda volta ao dia de verdade para conferir "hoje".
    c.t.clock.advance(Date.now() - c.t.clock.now().getTime());
    resumo = await c.resumo(c.gerente);
    expect(resumo.indicators).toMatchObject({ appliedToday: 1, paidNotApplied: pagas.items.length - 1 });
    const historico = await c.historico(c.gerente, { unitId: c.unidade, from: c.ag.hoje(), to: c.ag.hoje() });
    expect(historico.items).toHaveLength(1);
    expect(historico.total).toBe(1);
    const relatorio = await c.gerente.get(
      `/reports/applied-doses?unitIds=${c.unidade}&from=${c.ag.hoje()}&to=${c.ag.hoje()}`,
      soUnidade(c.unidade),
    );
    expectStatus(relatorio, 200);
    expect((relatorio.body as { totals: Record<string, unknown> }).totals).toMatchObject({ applied: 1, reversed: 0 });
  });

  it('chegou ou comprou para aplicar na hora: "Aguardando agora", na ordem de chegada', async () => {
    const [ana, bia] = [await c.pessoa({ fullName: 'Ana Chegou' }), await c.pessoa({ fullName: 'Bia Comprou' })];
    await receberLote(c.admin, c.sup, c.unidade, {
      lote: 'CHEGADA1',
      validade: addDays(c.ag.hoje(), 60),
      doses: 5,
      hoje: c.ag.hoje(),
    });
    await vender(bia, 1, 'immediate');
    const daAna = await vender(ana);
    const horario = await c.agendar(ana, daAna.direitos, c.ag.horario(0, '10:00'));
    let espera = await c.fila(c.aplicadora, { unitId: c.unidade, focus: 'waiting', period: 'all' });
    expect(espera.items.map((i) => i.patient!.personId)).toEqual([bia]);
    expect(espera.items[0]).toMatchObject({ dayBasis: 'sale', waiting: true, day: c.ag.hoje() });
    c.t.clock.advance(60_000);
    const chegada = await c.recepcao.post(
      `/appointments/${horario.id}/check-in`,
      { version: horario.version },
      { headers: { 'Idempotency-Key': crypto.randomUUID(), 'X-Unit-Id': c.unidade } },
    );
    expectStatus(chegada, 200);
    espera = await c.fila(c.aplicadora, { unitId: c.unidade, focus: 'waiting', period: 'all' });
    expect(espera.items.map((i) => i.patient!.personId)).toEqual([bia, ana]);
    expect((await c.resumo(c.aplicadora)).indicators.waiting).toBe(2);
  });

  it('limite de buscas: o nome conta quando acha gente de outra unidade, e o CPF conta em toda página', async () => {
    const limite = (patientSearchesPerHour: number) =>
      c.db((tx) => tx.tenant.update({ where: { id: c.net.tenantId }, data: { patientSearchesPerHour } }));
    const contadas = async () =>
      (await c.db((tx) => tx.usageCounter.findMany({ where: { bucket: 'patient_search' } }))).reduce(
        (n, u) => n + u.count,
        0,
      );
    const auditadas = () => c.db((tx) => tx.auditEvent.count({ where: { action: 'patient.searched' } }));
    const { nav: daOutra } = await c.usuario('unit_manager', c.outra, true);
    const cpf = cpfValido();
    const pessoa = await c.pessoa({ fullName: 'Limite Fictício', cpf });
    await vender(pessoa, 3);
    const porNome = (over: object = {}) =>
      c.fila(daOutra, { unitId: c.outra, period: 'all', search: 'limite ficticio', ...over });

    // Dez ao mesmo tempo, da mesma pessoa: todas respondem, e todas contam.
    await limite(12);
    const juntas = await Promise.all(Array.from({ length: 10 }, () => porNome()));
    for (const f of juntas) expect(f).toMatchObject({ elsewhereLimited: false, elsewhere: [{}, {}, {}] });
    expect(await contadas()).toBe(10);
    expect(await auditadas()).toBe(10);

    // No limite, a fila da unidade responde, sem procurar nas outras, e diz isso.
    await limite(10);
    expect(await porNome()).toMatchObject({ elsewhereLimited: true, elsewhere: [], counts: { status: { open: 0 } } });
    expect(await contadas()).toBe(10);
    // Quem chega por um atalho (pessoa já escolhida) não está procurando.
    expect(await porNome({ search: '', personId: pessoa })).toMatchObject({
      elsewhereLimited: false,
      elsewhere: [{}, {}, {}],
    });

    // Pelo CPF, cada página conta; no limite, é recusada em qualquer lista.
    const porCpf = (rota: string, corpo: object) =>
      c.gerente.post(`/vaccination-center/${rota}/query`, { unitId: c.unidade, search: cpf, ...corpo });
    const antes = await contadas();
    const primeira = await c.fila(c.gerente, { unitId: c.unidade, period: 'all', search: cpf, limit: 2 });
    expect(primeira.nextCursor).not.toBeNull();
    await c.fila(c.gerente, {
      unitId: c.unidade,
      period: 'all',
      search: cpf,
      limit: 2,
      cursor: primeira.nextCursor!,
    });
    expect(await contadas()).toBe(antes + 2);
    for (const [rota, corpo] of [
      ['applications', {}],
      ['returns', { view: 'all' }],
      ['reactions', {}],
    ] as const)
      expectStatus(await porCpf(rota, corpo), 200);
    expect(await contadas()).toBe(antes + 5);
    // O limite é por pessoa da equipe: a gerente ainda tem cinco das dez.
    for (let i = 0; i < 5; i += 1) expectStatus(await porCpf('returns', { view: 'all' }), 200);
    for (const [rota, corpo] of [
      ['doses', { period: 'all', limit: 2, cursor: primeira.nextCursor }],
      ['applications', {}],
      ['returns', { view: 'all' }],
      ['reactions', {}],
    ] as const)
      expectProblem(await porCpf(rota, corpo), 429, 'patient.usage_limit_reached');
  });

  it('a busca por nome acha só quem tem o nome, e a dose do cadastro repetido responde pelo nome do principal', async () => {
    const principal = await c.pessoa({ fullName: 'Quitéria Principal Fictícia' });
    const repetido = await c.pessoa({ fullName: 'Kiteria Repetida Fictícia' });
    const outra = await c.pessoa({ fullName: 'Outra Pessoa Fictícia' });
    const { direitos } = await c.venderPacote({ pessoaId: repetido, doses: 1, intervalo: null });
    const aplicada = await c.aplicar(c.gerente, direitos[0]!);
    expectStatus(
      await c.admin.post(`/patients/${repetido}/inactivate`, {
        reason: 'duplicate',
        duplicateOfId: principal,
        version: 1,
      }),
      200,
    );
    const pessoas = async (search: string) => {
      const res = await c.gerente.post('/vaccination-center/people/query', { unitId: c.unidade, search });
      expectStatus(res, 200);
      return VaccinationPeopleSchema.parse(res.body).items.map((p) => p.personId);
    };
    expect(await pessoas('quiteria')).toEqual([principal]);
    expect(await pessoas('OUTRA pessoa ficticia')).toEqual([outra]);
    // O repetido não aparece como pessoa, mas a dose aplicada nele é achada pelos dois nomes.
    expect(await pessoas('kiteria')).toEqual([]);
    const historico = async (search: string) =>
      (await c.historico(c.gerente, { unitId: c.unidade, search })).items.map((a) => a.applicationId);
    expect(await historico('quiteria principal')).toEqual([aplicada.id]);
    expect(await historico('kiteria')).toEqual([aplicada.id]);
    expect(await historico('outra pessoa')).toEqual([]);
  });

  it('cenário 10: cada perfil vê o seu, e a contagem, a busca e a lista respeitam a mesma unidade', async () => {
    const pessoa = await c.pessoa({ fullName: 'Perfil Fictício' });
    const { direitos } = await c.venderPacote({ pessoaId: pessoa, doses: 1, intervalo: null });
    const aplicada = await c.aplicar(c.gerente, direitos[0]!);

    // Aplicadora: aplica e vê o histórico, sem dado financeiro.
    const filaDela = await c.fila(c.aplicadora);
    expect(filaDela.items.length).toBeGreaterThan(0);
    expect(filaDela.items.every((i) => i.payment === null)).toBe(true);
    expect((await c.resumo(c.aplicadora)).indicators.paidNotApplied).toBeNull();
    expectProblem(
      await c.aplicadora.post('/vaccination-center/doses/query', { unitId: c.unidade, payment: 'paid' }),
      403,
      'access.forbidden',
    );
    expect((await c.historico(c.aplicadora)).items).toHaveLength(1);
    // Sem ler o cadastro, o CPF não é critério de busca dela, e a pessoa só aparece pela dose ou aplicação da unidade.
    const pessoas = await c.aplicadora.post('/vaccination-center/people/query', {
      unitId: c.unidade,
      search: 'Perfil',
    });
    expectStatus(pessoas, 200);
    expect(VaccinationPeopleSchema.parse(pessoas.body).items.map((p) => p.personId)).toEqual([pessoa]);
    const semVinculo = await c.pessoa({ fullName: 'Desconhecido da Aplicadora' });
    expect(
      (await c.aplicadora.post('/vaccination-center/people/query', { unitId: c.unidade, search: 'Desconhecido' })).body,
    ).toEqual({ items: [], more: false });
    expectProblem(
      await c.aplicadora.get(`/vaccination-center/people/${semVinculo}`, { csrf: true }),
      404,
      'resource.not_found',
    );
    const ficha = await c.aplicadora.get(`/vaccination-center/people/${pessoa}`, { csrf: true });
    expectStatus(ficha, 200);
    expect(VaccinationPersonViewSchema.parse(ficha.body).timeline.map((e) => e.kind)).toEqual(['applied']);

    // Recepção: a fila e os retornos, com o pagamento; nada clínico.
    const filaRecepcao = await c.fila(c.recepcao);
    expect(filaRecepcao.items.every((i) => i.payment !== null)).toBe(true);
    expect((await c.resumo(c.recepcao)).indicators.appliedToday).toBeNull();
    await c.retornos(c.recepcao);
    for (const recusa of [
      c.recepcao.post('/vaccination-center/applications/query', { unitId: c.unidade }),
      c.recepcao.post('/vaccination-center/reactions/query', { unitId: c.unidade }),
      c.recepcao.get(`/vaccination-center/applications/${aplicada.id}`, { csrf: true }),
      c.recepcao.get(`/vaccination-center/people/${pessoa}`, { csrf: true }),
      c.recepcao.get(`/vaccination-center/doses/${direitos[0]!}?unitId=${c.unidade}`, { csrf: true }),
      c.recepcao.post(`/vaccination-center/applications/${aplicada.id}/document`, { kind: 'receipt' }),
    ])
      expectProblem(await recusa, 403, 'access.forbidden');

    // Caixa: nenhuma tela da Central.
    const caixa = await c.usuario('cashier', c.unidade);
    expectProblem(await caixa.nav.post('/vaccination-center/summary', { unitId: null }), 403, 'access.forbidden');

    // A outra unidade não existe para quem não trabalha nela; "todas" é só as da pessoa.
    for (const [caminho, nav] of [
      ['summary', c.gerente],
      ['doses/query', c.gerente],
      ['returns/query', c.recepcao],
      ['applications/query', c.aplicadora],
      ['reactions/query', c.gerente],
    ] as const) {
      const p = expectProblem(
        await nav.post(`/vaccination-center/${caminho}`, { unitId: c.outra }),
        400,
        'validation_failed',
      );
      expect(p.errors?.map((e) => e.path)).toEqual(['unitId']);
    }
    const daOutra = await c.usuario('unit_manager', c.outra);
    const resumoDaOutra = await c.resumo(daOutra.nav, null);
    expect(resumoDaOutra.units.map((u) => u.unit.id)).toEqual([c.outra]);
    expect(resumoDaOutra.status.open).toBe(0);
    expect((await c.fila(daOutra.nav, { unitId: null, period: 'all' })).items).toEqual([]);
    expectProblem(
      await daOutra.nav.get(`/vaccination-center/applications/${aplicada.id}`, { csrf: true }),
      404,
      'resource.not_found',
    );
    // A gestão da rede soma as unidades, e o total é a soma delas.
    const rede = await c.resumo(c.admin, null);
    expect(rede.unit).toBeNull();
    expect(rede.units.length).toBeGreaterThan(1);
    expect(rede.units.reduce((n, u) => n + u.status.open, 0)).toBe(rede.status.open);
  });
});
