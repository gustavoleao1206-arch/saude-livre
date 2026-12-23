import { addDays } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { expectProblem, expectStatus, FakeClock } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { divergencias, naUnidade, receberLote, soUnidade, venderDoses } from '../appointments/support.js';
import { type Central, montarCentral } from './support.js';

const MINUTO = 60_000;

/** Central de Vacinação (ADR-0068): conferir e registrar uma dose, com o que impede e a disputa entre pessoas. */
describe('Central de Vacinação: conferência, bloqueios, concorrência e hora da aplicação', () => {
  let owner: PrismaClient;
  let c: Central;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner);
  }, 60_000);
  afterEach(() => c.fechar());
  afterAll(() => owner.$disconnect());

  const vender = async (beneficiarioId: string, quantidade = 1) =>
    (
      await venderDoses(c.admin, c.unidade, {
        vacinaId: c.sup.vacinaId,
        beneficiarioId,
        pagadorId: c.familia.maeId,
        quantidade,
        intent: 'immediate',
      })
    ).direitos;
  const receber = (lote: string, dias: number, doses: number, unidade = c.unidade) =>
    receberLote(c.admin, c.sup, unidade, { lote, validade: addDays(c.ag.hoje(), dias), doses, hoje: c.ag.hoje() });
  const contar = (acao: string) => c.db((tx) => tx.auditEvent.count({ where: { action: acao } }));
  /** Tira as doses do lote da semente do caminho: só vale o que cada caso recebe. */
  const esvaziarSemente = async () => {
    const { onHand, blocked, reserved } = await c.estoque(c.sup.loteId);
    const livres = onHand - blocked - reserved;
    if (livres > 0) await bloquear(c.sup.loteId, livres);
  };
  const bloquear = async (lotId: string, doses: number, origin = 'manual') => {
    const res = await c.admin.post(
      '/stock/blocks',
      {
        unitId: c.unidade,
        lotId,
        doses,
        origin,
        ...(origin === 'quarantine' ? { quarantineReason: 'damage' } : {}),
        reason: 'Bloqueio do teste da Central',
      },
      naUnidade(c.unidade),
    );
    expectStatus(res, 201);
    return (res.body as { id: string }).id;
  };

  it('abrir a conferência não reserva, não baixa e não registra; mostra pessoa, venda, histórico e termo', async () => {
    const pessoa = await c.pessoa({ fullName: 'Conferência Fictícia' });
    const { direitos } = await c.venderPacote({ pessoaId: pessoa, doses: 2 });
    const antes = await c.estoque(c.sup.loteId);
    const ctx = await c.conferir(c.gerente, direitos[0]!);
    expect(ctx).toMatchObject({
      unit: { id: c.unidade },
      patient: { personId: pessoa, isMinor: false, guardians: [] },
      dose: { number: 1, count: 2, payment: 'paid', origin: { kind: 'package' } },
      sale: { showsPeople: true, buyer: c.familia.nomeMae, financialResponsible: c.familia.nomeMae },
      term: 'not_sent',
      history: [],
      alerts: [],
      blocks: [],
      permissions: { backdate: true, forecast: true },
    });
    // A 2ª dose da mesma pessoa vem para conferir em sequência.
    expect(ctx.siblings).toMatchObject([{ entitlementId: direitos[1], sameItem: true }]);
    // A da outra compra da mesma vacina aparece, mas não é a sequência desta.
    const { direitos: deOutra } = await c.venderPacote({ pessoaId: pessoa, doses: 1, intervalo: null });
    const comOutra = (await c.conferir(c.gerente, direitos[0]!)).siblings;
    expect(comOutra.map((s) => [s.entitlementId, s.sameItem]).sort()).toEqual(
      [
        [direitos[1], true],
        [deOutra[0], false],
      ].sort(),
    );
    // Para a aplicadora, sem o nome de quem comprou nem o pagamento.
    const dela = await c.conferir(c.aplicadora, direitos[0]!);
    expect(dela.sale).toMatchObject({ showsPeople: false, buyer: null, financialResponsible: null });
    expect(dela.dose.payment).toBeNull();
    expect(dela.permissions.backdate).toBe(false);
    expect(await c.estoque(c.sup.loteId)).toEqual(antes);
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(0);
    expect(await contar('vaccination_center.dose_viewed')).toBe(3);

    // Depois da 1ª, a conferência da 2ª mostra o histórico e avisa que a mesma vacina é recente.
    await c.aplicar(c.gerente, direitos[0]!);
    const segunda = await c.conferir(c.gerente, direitos[1]!);
    expect(segunda.history).toMatchObject([{ source: 'application', sameSeries: true, dose: 'D1' }]);
    expect(segunda.alerts.map((a) => a.kind)).toEqual(['same_vaccine_recent']);
    // A criança sem o que falta: responsável vem do cadastro.
    const [doFilho] = await vender(c.familia.filhoId);
    const crianca = await c.conferir(c.gerente, doFilho!);
    expect(crianca.patient).toMatchObject({ isMinor: true, guardians: [{ id: c.familia.maeId }] });
  });

  it('cenário 04: duas pessoas confirmam a mesma dose ao mesmo tempo: uma conclui, com um registro e uma baixa', async () => {
    const pessoa = await c.pessoa();
    const [direito] = await vender(pessoa);
    const antes = await c.estoque(c.sup.loteId);
    const respostas = await Promise.all([
      c.tentar(c.gerente, direito!),
      c.tentar(c.aplicadora, direito!),
      c.tentar(c.gerente, direito!),
    ]);
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 409, 409]);
    for (const r of respostas.filter((x) => x.status !== 201))
      expect((r.body as { code: string }).code).toBe('application.entitlement_unavailable');
    const depois = await c.estoque(c.sup.loteId);
    expect(depois.onHand).toBe(antes.onHand - 1);
    expect(depois.movimentos).toBe(antes.movimentos + 1);
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(1);
    expect(await contar('application.created')).toBe(1);
    expect(await c.db((tx) => tx.rndsOutbox.count())).toBe(1);
    expect((await c.historico(c.gerente)).items).toHaveLength(1);

    // A mesma confirmação enviada de novo (a rede caiu) devolve o mesmo registro.
    const [outro] = await vender(pessoa);
    const o = await c.opcoes(c.gerente, outro!);
    const corpo = {
      unitId: c.unidade,
      entitlementId: outro,
      lotId: o.lots[0]!.lotId,
      dose: 'D2',
      route: 'intramuscular',
      site: 'left_deltoid',
      screeningVersion: o.screening.version,
      screening: o.screening.questions.map((q) => ({
        questionId: q.id,
        answer: q.riskAnswer === 'yes' ? 'no' : 'yes',
      })),
    };
    const chave = naUnidade(c.unidade);
    const primeira = await c.gerente.post('/applications', corpo, chave);
    const repetida = await c.gerente.post('/applications', corpo, chave);
    expectStatus(primeira, 201);
    expect((repetida.body as { id: string }).id).toBe((primeira.body as { id: string }).id);
    expect((await c.estoque(c.sup.loteId)).onHand).toBe(antes.onHand - 2);
  });

  it('cenário 04: duas doses disputam a última do lote: uma conclui, e o saldo não fica negativo', async () => {
    await esvaziarSemente();
    const lote = await receber('ULTIMA01', 90, 1);
    const [ana, bia] = [await c.pessoa(), await c.pessoa()];
    const [daAna] = await vender(ana);
    const [daBia] = await vender(bia);
    const respostas = await Promise.all([
      c.tentar(c.gerente, daAna!, { lotId: lote }),
      c.tentar(c.aplicadora, daBia!, { lotId: lote }),
    ]);
    expect(respostas.map((r) => r.status).sort()).toEqual([201, 422]);
    expect(respostas.map((r) => (r.body as { code?: string }).code)).toContain('application.lot_unavailable');
    expect(await c.estoque(lote)).toMatchObject({ onHand: 0, reserved: 0 });
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(1);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
    // Quem perdeu vê por que não dá para aplicar.
    const perdeu = respostas[0].status === 201 ? daBia! : daAna!;
    expect((await c.conferir(c.gerente, perdeu)).blocks).not.toEqual([]);
  });

  it('cenário 05: lote vencido, bloqueado, em quarentena, recolhido, de outra vacina ou de outra unidade é recusado e explicado', async () => {
    await esvaziarSemente();
    const pessoa = await c.pessoa();
    const [direito] = await vender(pessoa);
    const recusa = async (lotId: string) => {
      const antes = await c.estoque(lotId);
      const r = await c.tentar(c.gerente, direito!, { lotId, lotReason: 'Escolha do teste' });
      expect(r.status, JSON.stringify(r.body)).toBeGreaterThanOrEqual(400);
      expect(await c.estoque(lotId)).toEqual(antes);
      return (r.body as { code: string }).code;
    };
    // Só lote de outra unidade: aqui, não há dose.
    const deFora = await receber('DEFORA01', 90, 3, c.outra);
    expect(await recusa(deFora)).toBe('application.lot_unavailable');

    // Lote bom, com saldo aqui, mas de outra vacina: não aparece para escolher, e mandar o número dele é recusado.
    const criar = async (path: string, corpo: object) => {
      const res = await c.admin.post(path, corpo, naUnidade(c.unidade));
      expectStatus(res, 201);
      return (res.body as { id: string }).id;
    };
    const outraVacina = await criar('/vaccines', { name: 'Vacina Fictícia Diferente', route: 'intramuscular' });
    const apresentacaoId = await criar('/vaccine-products', {
      vaccineId: outraVacina,
      manufacturer: 'Fabricante Fictício',
      tradeName: 'Produto Fictício Diferente',
      anvisaRegistration: '1112223334445',
      dosesPerVial: 1,
      vialsPerPack: 10,
    });
    const incompativel = await receberLote(c.admin, { ...c.sup, apresentacaoId }, c.unidade, {
      lote: 'OUTRAVAC',
      validade: addDays(c.ag.hoje(), 90),
      doses: 3,
      hoje: c.ag.hoje(),
    });
    expect((await c.opcoes(c.gerente, direito!)).lots.map((l) => l.lotId)).not.toContain(incompativel);
    expect(await recusa(incompativel)).toBe('application.lot_unavailable');

    const parado = await receber('PARADO01', 90, 2);
    await bloquear(parado, 2);
    expect((await c.conferir(c.gerente, direito!)).blocks).toContain('lot_blocked');
    expect(await recusa(parado)).toBe('application.lot_unavailable');

    const quarentena = await receber('QUARENT1', 90, 2);
    await bloquear(quarentena, 2, 'quarantine');
    expect(await recusa(quarentena)).toBe('application.lot_unavailable');

    const recolhido = await receber('RECOLHE1', 90, 2);
    expectStatus(
      await c.admin.post(
        '/stock/recalls',
        { vaccineId: c.sup.vacinaId, lotNumber: 'RECOLHE1', reason: 'Alerta sintético' },
        naUnidade(c.unidade),
      ),
      201,
    );
    expect((await c.conferir(c.gerente, direito!)).blocks).toContain('lot_recalled');
    expect(await recusa(recolhido)).toBe('application.lot_unavailable');

    // Vencido: a entrada foi feita antes; hoje o lote já passou da validade.
    const vencido = await receber('VENCIDO1', 90, 2);
    await c.db(
      (tx) =>
        tx.$executeRaw`UPDATE stock_lots SET expires_on = ${addDays(c.ag.hoje(), -1)}::date WHERE id = ${vencido}::uuid`,
    );
    expect((await c.conferir(c.gerente, direito!)).blocks).toContain('lot_expired');
    expect(await recusa(vencido)).toBe('application.lot_unavailable');
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(0);
  });

  it('cenário 05: escolher outro lote pede motivo e deixa rastro; o rótulo diferente do lote é recusado', async () => {
    await esvaziarSemente();
    const primeiro = await receber('FEFO0001', 60, 2);
    const depois = await receber('FEFO0002', 200, 2);
    const [direito, outro] = await vender(await c.pessoa(), 2);
    const o = await c.opcoes(c.gerente, direito!);
    expect(o.lots[0]!.lotId).toBe(primeiro);
    const semMotivo = await c.tentar(c.gerente, direito!, { lotId: depois });
    expect(expectProblem(semMotivo, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['lotReason']);
    const rotulo = await c.tentar(c.gerente, direito!, {
      lotId: primeiro,
      verifiedLot: { lotNumber: 'OUTRO', expiresOn: addDays(c.ag.hoje(), 60) },
    });
    expect(rotulo.status).toBeGreaterThanOrEqual(400);
    const aplicada = await c.aplicar(c.gerente, direito!, {
      lotId: depois,
      lotReason: 'Frasco já separado na bancada',
    });
    expect(aplicada).toMatchObject({ lot: { number: 'FEFO0002' }, alerts: ['lot_outside_fefo'] });
    const evento = await c.db((tx) => tx.auditEvent.findFirstOrThrow({ where: { action: 'application.created' } }));
    expect(JSON.stringify(evento.changes)).toContain('lot_outside_fefo');
    // O próximo volta a sugerir o que vence primeiro.
    expect((await c.opcoes(c.gerente, outro!)).lots[0]!.lotId).toBe(primeiro);
  });

  it('cenário 06: vendida numa unidade e aplicada em outra: explicada, bloqueada sem o acerto e sem cobrar de novo', async () => {
    const { nav: daOutra } = await c.usuario('unit_manager', c.outra, true);
    const pessoa = await c.pessoa({ fullName: 'Viajante Fictício' });
    const [direito] = await vender(pessoa);
    const loteDeLa = await receber('DELA0001', 120, 3, c.outra);
    const aqui = await c.estoque(c.sup.loteId);

    // Sem o acerto entre os CNPJs: achada pela busca, com o motivo antes de começar, e recusada no servidor.
    let fila = await c.fila(daOutra, { unitId: c.outra, period: 'all', search: 'Viajante' });
    expect(fila.items).toEqual([]);
    expect(fila.elsewhere).toMatchObject([{ entitlementId: direito, unit: { id: c.unidade }, block: 'other_company' }]);
    expect(JSON.stringify(fila.elsewhere)).not.toMatch(/payment|saleNumber/);
    expect((await c.conferir(daOutra, direito!, c.outra)).blocks[0]).toBe('other_company');
    expectProblem(
      await daOutra.get(`/applications/options?unitId=${c.outra}&entitlementId=${direito!}`, soUnidade(c.outra)),
      409,
      'dose.other_entity',
    );

    // Com o acerto ligado: aplica lá, baixa lá, e a venda continua uma só.
    expectStatus(
      await c.admin.patch('/finance/intercompany/settings', {
        version: 0,
        crossEntityEnabled: true,
        feePerDose: '2.50',
      }),
      200,
    );
    const cobrancas = () =>
      c.db(async (tx) => ({
        vendas: await tx.sale.count(),
        pagamentos: await tx.salePayment.count(),
        notas: await tx.fiscalDocument.count(),
        doses: await tx.doseEntitlement.count(),
      }));
    const antes = await cobrancas();
    fila = await c.fila(daOutra, { unitId: c.outra, period: 'all', search: 'Viajante' });
    expect(fila.elsewhere).toMatchObject([{ entitlementId: direito, block: null }]);
    expect((await c.conferir(daOutra, direito!, c.outra)).blocks).toEqual([]);
    const aplicada = await c.aplicar(daOutra, direito!, { unitId: c.outra, lotId: loteDeLa });
    expect(aplicada).toMatchObject({ unit: { id: c.outra }, lot: { number: 'DELA0001' } });
    expect(await cobrancas()).toEqual(antes);
    expect(await c.estoque(loteDeLa, c.outra)).toMatchObject({ onHand: 2 });
    expect(await c.estoque(c.sup.loteId)).toEqual(aqui);
    // Um lançamento do acerto, e nenhum repetido.
    expect(await c.db((tx) => tx.intercompanyEntry.count())).toBe(1);
  });

  it('cenário 06: o pacote que não vale na outra unidade é recusado lá, com o motivo', async () => {
    const { nav: daOutra } = await c.usuario('unit_manager', c.outra, true);
    expectStatus(
      await c.admin.patch('/finance/intercompany/settings', { version: 0, crossEntityEnabled: true, feePerDose: '0' }),
      200,
    );
    const { direitos } = await c.venderPacote({
      pessoaId: await c.pessoa({ fullName: 'Restrita Fictícia' }),
      doses: 1,
      intervalo: null,
      unidades: [c.unidade],
    });
    const fila = await c.fila(daOutra, { unitId: c.outra, period: 'all', search: 'Restrita' });
    expect(fila.elsewhere).toMatchObject([{ block: 'package_unit' }]);
    expect((await c.conferir(daOutra, direitos[0]!, c.outra)).blocks[0]).toBe('package_unit');
    const res = await daOutra.get(
      `/applications/options?unitId=${c.outra}&entitlementId=${direitos[0]!}`,
      soUnidade(c.outra),
    );
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('a hora da aplicação: ajuste curto é livre; registro atrasado pede motivo e permissão, até 7 dias', async () => {
    // A venda nasce 10 dias atrás, para haver o que registrar depois.
    await c.fechar();
    const agora = Date.now();
    const relogio = new FakeClock(new Date(agora - 10 * 24 * 60 * MINUTO));
    c = await montarCentral(owner, { clock: relogio });
    const direitos = await vender(await c.pessoa(), 4);
    const antesDaVenda = await c.tentar(c.gerente, direitos[0]!, {
      appliedAt: new Date(agora - 11 * 24 * 60 * MINUTO).toISOString(),
    });
    expect(expectProblem(antesDaVenda, 400, 'validation_failed').errors?.map((e) => e.path)).toEqual(['appliedAt']);

    relogio.advance(agora - relogio.now().getTime());
    await c.entrarDeNovo();
    const noFuturo = await c.tentar(c.gerente, direitos[0]!, {
      appliedAt: new Date(agora + MINUTO * 60).toISOString(),
    });
    expectProblem(noFuturo, 400, 'validation_failed');
    const haPouco = new Date(agora - 10 * MINUTO).toISOString();
    const curta = await c.aplicar(c.aplicadora, direitos[0]!, {
      appliedAt: haPouco,
      notes: 'Chorou pouco e saiu bem.',
      guidance: 'Compressa fria se doer.',
    });
    expect(curta.applied.at).toBe(haPouco);
    // O texto não volta na resposta da aplicação nem vai para a auditoria.
    expect(JSON.stringify(curta)).not.toContain('Chorou');
    expect(JSON.stringify(await c.db((tx) => tx.auditEvent.findMany()))).not.toContain('Chorou');

    const ontem = new Date(agora - 26 * 60 * MINUTO).toISOString();
    expectProblem(
      await c.tentar(c.aplicadora, direitos[1]!, {
        appliedAt: ontem,
        dose: 'D2',
        backdateReason: 'Sistema fora do ar',
      }),
      403,
      'application.backdate_not_allowed',
    );
    const semMotivo = expectProblem(
      await c.tentar(c.gerente, direitos[1]!, { appliedAt: ontem, dose: 'D2' }),
      400,
      'validation_failed',
    );
    expect(semMotivo.errors?.map((e) => e.path)).toEqual(['backdateReason']);
    const longe = expectProblem(
      await c.tentar(c.gerente, direitos[1]!, {
        appliedAt: new Date(agora - 8 * 24 * 60 * MINUTO).toISOString(),
        dose: 'D2',
        backdateReason: 'Sistema fora do ar',
      }),
      400,
      'validation_failed',
    );
    expect(longe.errors?.map((e) => e.path)).toEqual(['appliedAt']);
    const atrasada = await c.aplicar(c.gerente, direitos[1]!, {
      appliedAt: ontem,
      dose: 'D2',
      backdateReason: 'Sistema fora do ar',
    });
    expect(atrasada.applied.at).toBe(ontem);
    const linha = await c.db((tx) => tx.vaccineApplication.findUniqueOrThrow({ where: { id: atrasada.id } }));
    expect(linha.createdAt.getTime()).toBeGreaterThan(linha.appliedAt.getTime());
    const eventos = await c.db((tx) => tx.auditEvent.findMany({ where: { action: 'application.created' } }));
    expect(eventos.filter((e) => JSON.stringify(e.changes).includes('backdated'))).toHaveLength(1);
  });
});
