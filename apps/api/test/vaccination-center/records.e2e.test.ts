import {
  addDays,
  localDateTimeOf,
  type ReactionDetail,
  ReactionDetailSchema,
  ReactionPageSchema,
  RectificationOptionsSchema,
  VaccinationDocumentSchema,
  type VaccinationRecordDetail,
  VaccinationRecordDetailSchema,
  type VaccineApplication,
  VaccineApplicationSchema,
} from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import {
  RNDS_PROVIDER,
  type RndsProvider,
  type RndsSession,
} from '../../src/modules/official-records/rnds-provider.js';
import { RndsQueueService } from '../../src/modules/official-records/rnds-queue.service.js';
import { expectProblem, expectStatus, type TestBrowser } from '../support/auth-app.js';
import { createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';
import { divergencias, naUnidade, receberLote, soUnidade, venderDoses } from '../appointments/support.js';
import { type Central, montarCentral } from './support.js';

const MINUTO = 60_000;

/** Central de Vacinação (ADR-0068), cenários 08 e 09: o registro, a correção, o estorno, a reação e o comprovante. */
describe('Central de Vacinação: histórico, correção, estorno, reações e comprovante', () => {
  let owner: PrismaClient;
  let c: Central;
  let pessoa: string;

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    c = await montarCentral(owner);
    pessoa = await c.pessoa({ fullName: 'Registro Fictício' });
  }, 60_000);
  afterEach(() => c.fechar());
  afterAll(() => owner.$disconnect());

  const vender = async (quantidade = 1) =>
    (
      await venderDoses(c.admin, c.unidade, {
        vacinaId: c.sup.vacinaId,
        beneficiarioId: pessoa,
        pagadorId: c.familia.maeId,
        quantidade,
        intent: 'immediate',
      })
    ).direitos;
  const ver = async (nav: TestBrowser, id: string): Promise<VaccinationRecordDetail> => {
    const res = await nav.get(`/vaccination-center/applications/${id}`, { csrf: true });
    expectStatus(res, 200);
    return VaccinationRecordDetailSchema.parse(res.body);
  };
  const corrigir = (nav: TestBrowser, a: VaccineApplication, over: Record<string, unknown>, opcoes = chave()) =>
    nav.post(
      `/applications/${a.id}/rectification`,
      {
        lotId: a.lot.id,
        dose: a.dose,
        site: a.site,
        appliedAt: a.applied.at,
        reason: 'O rótulo conferido é de outro lote',
        ...over,
      },
      opcoes,
    );
  const estornar = (nav: TestBrowser, id: string, corpo: object, opcoes = chave()) =>
    nav.post(`/applications/${id}/reversal`, corpo, opcoes);
  const contar = () =>
    c.db(async (tx) => ({
      movimentos: await tx.stockMovement.count(),
      registros: await tx.vaccineApplication.count(),
      envios: await tx.rndsOutbox.count(),
      saldo: (await tx.stockBalance.findMany({ orderBy: { lotId: 'asc' } })).map((s) => [
        s.lotId,
        s.onHand,
        s.blocked,
        s.reserved,
      ]),
    }));
  const relatar = async (nav: TestBrowser, applicationId: string, over: object = {}) =>
    nav.post(
      '/vaccination-center/reactions',
      {
        applicationId,
        onsetAt: new Date().toISOString(),
        severity: 'not_serious',
        notification: 'pending',
        description: 'Dor e inchaço no local.',
        conduct: 'Compressa fria.',
        ...over,
      },
      chave(),
    );
  const anotar = (nav: TestBrowser, r: ReactionDetail, over: object) =>
    nav.post(
      `/vaccination-center/reactions/${r.id}/entries`,
      {
        kind: 'follow_up',
        lastSeq: r.entries[0]!.seq,
        onsetAt: r.onsetAt,
        severity: r.severity,
        notification: r.notification,
        description: 'Sem queixas no telefonema.',
        ...over,
      },
      chave(),
    );
  /** Um lote que vence depois do da semente: a sugestão continua sendo o da semente. */
  const outroLote = (lote: string, doses = 3) =>
    receberLote(c.admin, c.sup, c.unidade, {
      lote,
      validade: addDays(c.ag.hoje(), 900),
      doses,
      hoje: c.ag.hoje(),
    });

  it('cenário 09: corrigir o lote troca as baixas, guarda o original e pode ser repetida sem efeito novo', async () => {
    const certo = await outroLote('CERTO001');
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!, { notes: 'Chegou com a carteira em papel.' });
    const antesErrado = await c.estoque(c.sup.loteId);
    const antesCerto = await c.estoque(certo);

    const opcoes = await c.gerente.get(`/applications/${a.id}/rectification`, soUnidade(c.unidade));
    expectStatus(opcoes, 200);
    const o = RectificationOptionsSchema.parse(opcoes.body);
    expect(o.current.lotId).toBe(c.sup.loteId);
    expect(o.lots.map((l) => l.lotId)).toContain(certo);

    // Nada mudou, motivo curto, quem aplicou e quem não corrige: recusados.
    expectProblem(await corrigir(c.gerente, a, {}), 422, 'application.nothing_to_rectify');
    expectProblem(await corrigir(c.gerente, a, { lotId: certo, reason: 'erro' }), 400, 'validation_failed');
    expectProblem(await corrigir(c.aplicadora, a, { lotId: certo }), 403, 'access.forbidden');

    const mesmaChave = chave();
    const respostas = [
      await corrigir(c.gerente, a, { lotId: certo, site: 'right_deltoid' }, mesmaChave),
      await corrigir(c.gerente, a, { lotId: certo, site: 'right_deltoid' }, mesmaChave),
    ];
    for (const r of respostas) expectStatus(r, 201);
    const nova = VaccineApplicationSchema.parse(respostas[0]!.body);
    expect((respostas[1]!.body as { id: string }).id).toBe(nova.id);
    expect(nova).toMatchObject({
      lot: { id: certo },
      site: 'right_deltoid',
      applied: { at: a.applied.at, userId: c.aplicadoraId },
      entitlementId: direito,
    });
    // De novo, com outra chave: o registro antigo já não vale.
    expectProblem(
      await corrigir(c.gerente, a, { lotId: certo, site: 'right_deltoid' }),
      409,
      'application.already_reversed',
    );
    expect((await c.estoque(c.sup.loteId)).onHand).toBe(antesErrado.onHand + 1);
    expect((await c.estoque(certo)).onHand).toBe(antesCerto.onHand - 1);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
    // Uma dose aplicada, dois registros guardados, uma correção na auditoria.
    expect(await c.db((tx) => tx.doseEntitlement.findUniqueOrThrow({ where: { id: direito! } }))).toMatchObject({
      status: 'applied',
    });
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(2);
    expect(await c.db((tx) => tx.auditEvent.count({ where: { action: 'application.rectified' } }))).toBe(1);

    const detalhe = await ver(c.gerente, nova.id);
    expect(detalhe).toMatchObject({ status: 'valid', notes: 'Chegou com a carteira em papel.' });
    expect(detalhe.corrections).toMatchObject([
      { fromId: a.id, toId: nova.id, reason: 'O rótulo conferido é de outro lote' },
    ]);
    expect(detalhe.corrections[0]!.changes.map((x) => x.field).sort()).toEqual(['lot', 'site']);
    const original = await ver(c.gerente, a.id);
    expect(original).toMatchObject({ status: 'corrected', currentId: nova.id });
    expect(original.permissions).toMatchObject({ correct: false, reverse: false, react: false });

    // O histórico conta a dose uma vez; o substituído só aparece quando pedido.
    const valendo = await c.historico(c.gerente);
    expect(valendo.items.map((i) => [i.applicationId, i.correction])).toEqual([[nova.id, true]]);
    expect(valendo.total).toBe(1);
  });

  it('cenário 09: duas pessoas corrigem ao mesmo tempo: uma alteração só', async () => {
    const certo = await outroLote('CERTO002');
    const { nav: outroGerente } = await c.usuario('unit_manager', c.unidade, true);
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!);
    const respostas = await Promise.all([
      corrigir(c.gerente, a, { lotId: certo }),
      corrigir(outroGerente, a, { lotId: certo }),
      estornar(c.gerente, a.id, { reason: 'Lançada em duplicidade' }),
    ]);
    expect(respostas.filter((r) => r.status < 300)).toHaveLength(1);
    for (const r of respostas.filter((x) => x.status >= 300)) expectProblem(r, 409, 'application.already_reversed');
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('cenário 09: corrigir a hora vale mesmo com o lote vencido depois; lote sem dose ou de fora é recusado', async () => {
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!);
    await c.db(
      (tx) =>
        tx.$executeRaw`UPDATE stock_lots SET expires_on = ${addDays(c.ag.hoje(), -1)}::date WHERE id = ${c.sup.loteId}::uuid`,
    );
    const antes = await c.estoque(c.sup.loteId);
    const deFora = await receberLote(c.admin, c.sup, c.outra, {
      lote: 'DEFORA02',
      validade: addDays(c.ag.hoje(), 90),
      doses: 2,
      hoje: c.ag.hoje(),
    });
    expectProblem(await corrigir(c.gerente, a, { lotId: deFora }), 422, 'application.rectification_lot_unavailable');
    // Depois de gravada ou antes da venda não pode; o minuto certo, sim.
    for (const quando of [Date.now() + 60 * MINUTO, Date.now() - 24 * 60 * MINUTO])
      expectProblem(
        await corrigir(c.gerente, a, { appliedAt: new Date(quando).toISOString() }),
        400,
        'validation_failed',
      );
    const res = await corrigir(c.gerente, a, { dose: 'D2', reason: 'Era a segunda dose da pessoa' });
    expectStatus(res, 201);
    expect(res.body).toMatchObject({ dose: 'D2', lot: { id: c.sup.loteId } });
    expect((await c.estoque(c.sup.loteId)).onHand).toBe(antes.onHand);
  });

  it('cenário 09: a dose usada não volta ao disponível: descartada vira perda, em dúvida vai para a quarentena', async () => {
    const [um, dois, tres] = await vender(3);
    const inicio = await c.estoque(c.sup.loteId);
    const livres = (e: typeof inicio) => e.onHand - e.blocked - e.reserved;
    const aplicadas = [];
    for (const [d, dose] of [
      [um, 'D1'],
      [dois, 'D2'],
      [tres, 'D3'],
    ] as const)
      aplicadas.push(await c.aplicar(c.aplicadora, d!, { dose }));
    const base = livres(await c.estoque(c.sup.loteId));

    expectProblem(
      await estornar(c.gerente, aplicadas[0]!.id, { reason: 'Pessoa trocada', doseOutcome: 'discarded' }),
      400,
      'validation_failed',
    );
    const umaVez = chave();
    const corpo = { reason: 'Aplicada em outra pessoa', doseOutcome: 'quarantine' };
    for (let i = 0; i < 2; i += 1) expectStatus(await estornar(c.gerente, aplicadas[0]!.id, corpo, umaVez), 200);
    let agora = await c.estoque(c.sup.loteId);
    expect(livres(agora)).toBe(base);
    expect(agora.blocked).toBe(inicio.blocked + 1);

    expectStatus(
      await estornar(c.gerente, aplicadas[1]!.id, {
        reason: 'Seringa caiu no chão',
        doseOutcome: 'discarded',
        lossReason: 'broken',
      }),
      200,
    );
    agora = await c.estoque(c.sup.loteId);
    expect(livres(agora)).toBe(base);

    // Não usada e conservada: aí sim volta.
    expectStatus(
      await estornar(c.gerente, aplicadas[2]!.id, { reason: 'Registro sem aplicação', doseOutcome: 'returned' }),
      200,
    );
    expect(livres(await c.estoque(c.sup.loteId))).toBe(base + 1);
    // As três doses contratadas voltam para a pessoa, e o histórico continua com os três registros.
    expect(
      await c.db((tx) => tx.doseEntitlement.count({ where: { id: { in: [um!, dois!, tres!] }, status: 'pending' } })),
    ).toBe(3);
    expect(await c.db((tx) => tx.vaccineApplication.count())).toBe(3);
    expect(await divergencias(owner, c.net.tenantId)).toBe(0);
  });

  it('cenário 08: com o DataSUS fora do ar, a aplicação vale, o envio espera e tentar de novo não repete nada', async () => {
    const provedor = c.t.app.get<RndsProvider>(RNDS_PROVIDER);
    const fila = c.t.app.get(RndsQueueService);
    // A unidade abre como sempre; só o envio passa por aqui, para falhar quando o teste pede.
    const aberta = (await provedor.open(c.net.tenantId, c.unidade))!;
    const enviar = vi.fn<RndsSession['submit']>((e) => aberta.submit(e));
    vi.spyOn(provedor, 'open').mockResolvedValue({ submit: enviar });
    const foraDoAr = (outcome: 'transient' | 'rejected') =>
      enviar.mockResolvedValueOnce({ ok: false, outcome, code: 'RNDS-INDISPONIVEL' });
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!);
    const antes = await contar();
    expect(antes).toMatchObject({ registros: 1, envios: 1 });
    const situacao = async () => (await c.historico(c.gerente)).items.map((i) => [i.applicationId, i.official?.status]);
    const minhas = () => enviar.mock.calls.filter(([e]) => e.applicationId === a.id).length;

    // Queda passageira: a pendência continua na fila, e a tela nunca diz que foi confirmado.
    foraDoAr('transient');
    await fila.runOnce();
    expect(minhas()).toBe(1);
    expect(await situacao()).toEqual([[a.id, 'pending']]);
    expect(await contar()).toEqual(antes);

    // A nova tentativa também falha, agora com recusa: vira erro, com o motivo, e a aplicação segue valendo.
    c.t.clock.advance(2 * MINUTO);
    foraDoAr('rejected');
    await fila.runOnce();
    expect(minhas()).toBe(2);
    expect(await situacao()).toEqual([[a.id, 'error']]);
    expect((await ver(c.gerente, a.id)).status).toBe('valid');
    expect(await contar()).toEqual(antes);

    // Reprocessar é o mesmo evento: confirma uma vez, sem outra aplicação, outra baixa ou outro envio.
    const reenviar = () => c.gerente.post(`/applications/${a.id}/official-record/retry`, {}, naUnidade(c.unidade));
    expectStatus(await reenviar(), 200);
    await fila.runOnce();
    expect(minhas()).toBe(3);
    expect(await situacao()).toEqual([[a.id, 'confirmed']]);
    expectProblem(await reenviar(), 409, 'application.official_record_not_retryable');
    await fila.runOnce();
    expect(minhas()).toBe(3);
    expect(await contar()).toEqual(antes);
  });

  it('cenário 08: comprovante, etiqueta e reação não mexem no estoque nem criam registro', async () => {
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!, { guidance: 'Volte se tiver febre alta.' });
    const antes = await contar();
    // O envio espera na fila, e isso não impede nada na sala.
    expect((await c.historico(c.gerente)).items[0]!.official).toMatchObject({ status: 'pending' });

    for (const kind of ['receipt', 'label', 'receipt', 'receipt']) {
      const res = await c.aplicadora.post(`/vaccination-center/applications/${a.id}/document`, { kind });
      expectStatus(res, 200);
      const doc = VaccinationDocumentSchema.parse(res.body);
      expect(doc).toMatchObject({ application: { id: a.id }, guidance: 'Volte se tiver febre alta.' });
      expect(JSON.stringify(doc)).not.toMatch(/\d{3}\.\d{3}\.\d{3}-\d{2}/);
    }
    expect(await c.db((tx) => tx.auditEvent.count({ where: { action: 'application.document_printed' } }))).toBe(4);
    const reacao = await relatar(c.aplicadora, a.id);
    expectStatus(reacao, 201);
    // Reenviar o que ainda está na fila é recusado, sem efeito.
    expectProblem(
      await c.gerente.post(`/applications/${a.id}/official-record/retry`, {}, naUnidade(c.unidade)),
      409,
      'application.official_record_not_retryable',
    );
    expect(await contar()).toEqual(antes);

    // Estornada: não sai comprovante.
    expectStatus(await estornar(c.gerente, a.id, { reason: 'Registro sem aplicação', doseOutcome: 'returned' }), 200);
    const doEstornado = await c.gerente.post(`/vaccination-center/applications/${a.id}/document`, { kind: 'receipt' });
    expectProblem(doEstornado, 409, 'application.already_reversed');
  });

  it('reação: relato, acompanhamento, encerramento e correção, com o relato só para quem cuida', async () => {
    const [direito] = await vender();
    const a = await c.aplicar(c.aplicadora, direito!);
    expectProblem(
      await relatar(c.aplicadora, a.id, { onsetAt: new Date(Date.now() - 60 * MINUTO).toISOString() }),
      400,
      'validation_failed',
    );
    expectProblem(await relatar(c.aplicadora, a.id, { notification: 'notified' }), 400, 'validation_failed');
    expectProblem(await relatar(c.recepcao, a.id), 403, 'access.forbidden');
    const hoje = localDateTimeOf(new Date(), c.ag.tz).date;
    const res = await relatar(c.aplicadora, a.id, { followUpOn: hoje });
    expectStatus(res, 201);
    let caso = ReactionDetailSchema.parse(res.body);
    expect(caso).toMatchObject({ status: 'open', severity: 'not_serious', followUpOn: hoje, canWrite: true });
    expect(caso.entries).toMatchObject([
      { seq: 1, kind: 'report', description: 'Dor e inchaço no local.', registry: { council: 'COREN' } },
    ]);

    // A auditoria e a leitura de quem só consulta não trazem o relato.
    expect(JSON.stringify(await c.db((tx) => tx.auditEvent.findMany()))).not.toContain('inchaço');
    const { nav: auditor } = await c.usuario('auditor', c.unidade);
    const doAuditor = await auditor.get(`/vaccination-center/reactions/${caso.id}`, { csrf: true });
    expectStatus(doAuditor, 200);
    expect(ReactionDetailSchema.parse(doAuditor.body)).toMatchObject({
      canReadText: false,
      canWrite: false,
      entries: [{ description: null, conduct: null }],
    });

    // Duas pessoas anotam a partir da mesma leitura: a segunda lê a primeira antes.
    const juntas = await Promise.all([
      anotar(c.aplicadora, caso, { followUpOn: null }),
      anotar(c.gerente, caso, { severity: 'serious' }),
    ]);
    expect(juntas.map((r) => r.status).sort()).toEqual([201, 409]);
    expectProblem(
      juntas.find((r) => r.status === 409)!,
      409,
      'reaction.changed',
    );
    caso = ReactionDetailSchema.parse(juntas.find((r) => r.status === 201)!.body);
    const fechar = await anotar(c.gerente, caso, {
      kind: 'closing',
      severity: 'serious',
      notification: 'notified',
      notifiedOn: hoje,
      notificationProtocol: 'NOTIF-FICTICIA-1',
      description: 'Recuperação completa.',
    });
    expectStatus(fechar, 201);
    caso = ReactionDetailSchema.parse(fechar.body);
    expect(caso).toMatchObject({ status: 'closed', severity: 'serious', notification: 'notified' });
    expectProblem(await anotar(c.gerente, caso, {}), 400, 'validation_failed');
    const reaberto = await anotar(c.gerente, caso, { kind: 'reopening', notifiedOn: hoje, notificationProtocol: 'X1' });
    expectStatus(reaberto, 201);
    expect(ReactionDetailSchema.parse(reaberto.body).entries.map((e) => e.kind)).toEqual([
      'reopening',
      'closing',
      'follow_up',
      'report',
    ]);

    // A lista por lote, por pessoa e por gravidade; a reação acompanha o registro corrigido.
    const listar = async (corpo: object) => {
      const r = await c.gerente.post('/vaccination-center/reactions/query', { unitId: c.unidade, ...corpo });
      expectStatus(r, 200);
      return ReactionPageSchema.parse(r.body);
    };
    expect((await listar({ lot: a.lot.number })).items).toHaveLength(1);
    expect((await listar({ lot: 'NAOEXISTE' })).items).toHaveLength(0);
    expect((await listar({ search: 'registro ficticio' })).counts).toMatchObject({ open: 1, closed: 0 });
    const corrigida = await corrigir(c.gerente, a, { site: 'right_deltoid' });
    expectStatus(corrigida, 201);
    const vale = await ver(c.gerente, (corrigida.body as { id: string }).id);
    expect(vale.reactions.map((r) => r.id)).toEqual([caso.id]);
    expect((await c.historico(c.gerente)).items[0]!.reactions).toBe(1);
  });

  it('histórico: acha por lote, pessoa, vacina e período, na unidade e na rede, e mostra o estornado quando pedido', async () => {
    const [um, dois] = await vender(2);
    const a = await c.aplicar(c.aplicadora, um!);
    const b = await c.aplicar(c.aplicadora, dois!, { dose: 'D2' });
    expectStatus(await estornar(c.gerente, b.id, { reason: 'Registro sem aplicação', doseOutcome: 'returned' }), 200);
    const hoje = localDateTimeOf(new Date(), c.ag.tz).date;
    const ids = async (filtros: object) =>
      (await c.historico(c.admin, { unitId: null, ...filtros })).items.map((i) => i.applicationId);
    expect(await ids({})).toEqual([a.id]);
    expect(await ids({ lot: a.lot.number, from: hoje, to: hoje, vaccineId: c.sup.vacinaId })).toEqual([a.id]);
    expect(await ids({ search: 'registro ficticio' })).toEqual([a.id]);
    expect(await ids({ to: addDays(hoje, -1) })).toEqual([]);
    expect(await ids({ status: 'reversed' })).toEqual([b.id]);
    expect(await ids({ unitId: c.outra })).toEqual([]);
    expect(await ver(c.gerente, b.id)).toMatchObject({ status: 'reversed' });
    // A gerente de outra unidade não abre o registro daqui.
    const { nav: deFora } = await c.usuario('unit_manager', c.outra, true);
    expectProblem(
      await deFora.get(`/vaccination-center/applications/${a.id}`, { csrf: true }),
      404,
      'resource.not_found',
    );
  });
});
