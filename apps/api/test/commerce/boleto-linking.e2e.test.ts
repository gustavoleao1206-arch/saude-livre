import { randomUUID } from 'node:crypto';
import { type BoletoDraft, FinanceObligationSchema, FinanceTitlePageSchema } from '@sl/contracts';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { PrismaClient } from '../../src/generated/prisma/client.js';
import { createUser, expectNoInternalFields, systemRoleIds } from '../support/admin.js';
import { expectProblem, expectStatus } from '../support/auth-app.js';
import {
  boletoLine,
  BoletoWorld,
  freeDigits,
  OTHER_SUPPLIER_CNPJ,
  rowInput,
  SUPPLIER_CNPJ,
} from '../support/boletos.js';
import { createAppClient, createOwnerClient } from '../support/db.js';
import { chave } from '../support/patients.js';

/**
 * ADR-0071: os boletos vinculados à nota que já está em Contas a pagar. Os testes de aceite 01 a 12 do pedido do proprietário,
 * com fornecedor, notas e códigos SINTÉTICOS. Regra central: uma compra é uma obrigação só, e vincular distribui o saldo.
 */
describe('ADR-0071: boletos vinculados à nota (sl_test)', () => {
  let owner: PrismaClient;
  let w: BoletoWorld;

  const THREE = [105_493, 105_493, 105_494];
  const three = (number = '4521', base = 1) =>
    THREE.map((cents, i) => ({ dueOn: w.due(20 + 30 * i), cents, free: freeDigits(base + i), number }));
  const issues = (d: BoletoDraft) =>
    [...d.rows.flatMap((r) => r.issues), ...d.groups.flatMap((g) => g.issues)].map((i) => i.code);
  const amounts = (list: readonly { title: { amount: string } }[]) => list.map((p) => p.title.amount);

  beforeAll(() => {
    owner = createOwnerClient();
  });
  beforeEach(async () => {
    w = await BoletoWorld.open(owner);
  });
  afterEach(async () => {
    expect((await w.ledger()).divergences).toEqual([]);
    expectNoInternalFields(w.admin.responses);
    await w.t.close();
  });
  afterAll(async () => {
    await owner.$disconnect();
  });

  it('01 e 02: três boletos na nota certa, uma obrigação, o mesmo saldo e as outras contas intactas', async () => {
    const [note, second, third] = [
      await w.note(4521, '3164.80'),
      await w.note(4522, '14169.46'),
      await w.note(4523, '19919.07'),
    ];
    const before = await w.summary();
    expect(before.open).toEqual({ count: 3, amount: '37253.33' });
    expect(before.due.no_due).toEqual({ count: 3, amount: '37253.33' });
    const ledger = await w.ledger();

    const draft = await w.addFile((await w.draft()).id, w.pdf(three()));
    expect(draft.totals).toMatchObject({ codes: 3, pages: 3, pagesRead: 3, ready: 3, identified: '3164.80' });
    expect(draft.unassigned).toEqual([]);
    expect(draft.groups).toHaveLength(1);
    expect(draft.groups[0]).toMatchObject({
      target: { id: note.id, documentNumber: '4521', openAmount: '3164.80' },
      identification: 'supplier_number',
      state: 'ready',
      openBefore: '3164.80',
      openAfter: '3164.80',
      newAmount: '3164.80',
      withoutBoleto: '0.00',
      difference: '0.00',
      approval: 'pending',
    });
    // A prévia não grava nada.
    expect(await w.title(note.id)).toEqual(note);

    const done = await w.confirm(draft);
    expect(done.status).toBe('done');
    expect(done.rows).toEqual([]);
    expect(done.outcomes).toMatchObject([
      {
        target: { id: note.id, amount: '3164.80' },
        boletos: 3,
        balance: '3164.80',
        withoutBoleto: '0.00',
        approval: 'pending',
      },
    ]);

    const after = await w.obligation(note.id);
    expect(after.summary).toMatchObject({
      id: note.id,
      amount: '3164.80',
      openAmount: '3164.80',
      parcels: 3,
      parcelsWithBoleto: 3,
    });
    expect(amounts(after.parcels)).toEqual(['1054.93', '1054.93', '1054.94']);
    expect(after.parcels.map((p) => p.title.dueOn)).toEqual([w.due(20), w.due(50), w.due(80)]);
    expect(after.parcels.map((p) => [p.title.installment, p.title.installments])).toEqual([
      [1, 3],
      [2, 3],
      [3, 3],
    ]);
    expect(new Set(after.parcels.map((p) => p.title.documentNumber))).toEqual(new Set(['4521']));
    expect(after.parcels[0]!.title.id).toBe(note.id);
    expect(after.parcels.map((p) => p.boleto?.page)).toEqual([1, 2, 3]);
    expect(new Set(after.parcels.map((p) => p.boleto?.attachmentId)).size).toBe(1);

    const summary = await w.summary();
    expect(summary.open).toEqual({ count: 5, amount: '37253.33' });
    expect(summary.accounts).toBe(3);
    expect(summary.due.no_due).toEqual({ count: 2, amount: '34088.53' });
    expect([await w.title(second.id), await w.title(third.id)]).toEqual([second, third]);
    expect(await w.ledger()).toEqual(ledger);

    // Quem lançou e vinculou não aprova; outra pessoa aprova.
    expectProblem(await w.approve(note.id, w.admin), 403, 'finance.self_approval');
    for (const p of after.parcels) expectStatus(await w.approve(p.title.id), 200);
    expect((await w.obligation(note.id)).summary.status).toBe('approved');

    const audit = await w.inT((tx) => tx.auditEvent.findMany({ where: { action: 'finance.boletos_linked' } }));
    expect(audit).toHaveLength(1);
    const text = JSON.stringify(audit);
    for (const b of three()) expect(text).not.toContain(boletoLine(b.dueOn, b.cents, b.free));
    expect(text).not.toContain(SUPPLIER_CNPJ);
    expect(audit[0]!.changes).toMatchObject({
      identification: 'supplier_number',
      boletos: 3,
      before: { amount: '3164.80', open: '3164.80', parcels: 1 },
      after: { amount: '3164.80', open: '3164.80', parcels: 3 },
    });
  });

  it('03: a busca separa a prova da sugestão, e o valor igual nunca vincula sozinho', async () => {
    const [a, b] = [await w.note(5001, '500.00'), await w.note(5002, '500.00')];
    // Só o valor: as duas aparecem, e nenhuma é escolhida.
    let draft = await w.draft();
    draft = await w.save(draft, { rows: [w.typed(boletoLine(w.due(15), 50_000, freeDigits(10)))] });
    expect(draft.groups).toEqual([]);
    expect(new Set(draft.unassigned[0]!.candidates.map((c) => c.target.id))).toEqual(new Set([a.id, b.id]));
    expect(draft.unassigned[0]!.candidates[0]!.reasons).toContain('sum_is_balance');
    // Fornecedor e valor, sem o número: continua sugestão.
    draft = await w.save(draft, { rows: [{ ...rowInput(draft.rows[0]!), beneficiaryCnpj: SUPPLIER_CNPJ }] });
    expect(draft.groups).toEqual([]);
    // O número junto prova.
    draft = await w.save(draft, { rows: [{ ...rowInput(draft.rows[0]!), documentRef: 'NF-e 005.002' }] });
    expect(draft.groups).toMatchObject([{ target: { id: b.id }, identification: 'supplier_number', state: 'ready' }]);
    // A pessoa escolhe outra: vale a escolha, com a divergência de número à vista.
    draft = await w.save(draft, { rows: [{ ...rowInput(draft.rows[0]!), targetId: a.id }] });
    expect(draft.groups).toMatchObject([{ target: { id: a.id }, identification: 'person', state: 'confirm' }]);
    expect(issues(draft)).toContain('reference_differs');
    expectProblem(await w.confirmRaw(draft), 422, 'finance.boleto_pending');

    const search = async (text: string) => {
      const res = await w.admin.post('/finance/boleto-targets', { unitId: w.unit, search: text });
      expectStatus(res, 200);
      return (res.body as { items: { target: { id: string } }[] }).items.map((i) => i.target.id);
    };
    expect(await search('5002')).toEqual([b.id]);
    expect(await search('500,00')).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await search('11.444.777/0001-61')).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await search('distribuidora ficticia')).toEqual(expect.arrayContaining([a.id, b.id]));
    expect(await search('nota que não existe')).toEqual([]);
  });

  it('04: a leitura incompleta se completa à mão, com a IA e o reconhecimento desligados, e o rascunho se retoma', async () => {
    const note = await w.note(4521, '3164.80');
    let draft = await w.addFile((await w.draft(note.id)).id, w.pdf(['blank', 'blank', 'blank']));
    expect(draft.imageReading).toBe(false);
    expect(draft.rows).toEqual([]);
    expect(draft.files).toHaveLength(1);
    const fileId = draft.files[0]!.id;

    // O navegador leu os três códigos; um deles repetido em outra página do mesmo arquivo.
    const lines = [
      boletoLine(w.due(20), 105_493, freeDigits(1)),
      boletoLine(w.due(50), 0, freeDigits(2)),
      boletoLine(w.due(80), 105_494, freeDigits(3)),
    ];
    const scanned = (code: string, page: number) => ({
      id: randomUUID(),
      source: 'barcode' as const,
      code,
      fileId,
      page,
    });
    draft = await w.save(draft, {
      rows: [scanned(lines[0]!, 1), scanned(lines[1]!, 2), scanned(lines[2]!, 3), scanned(lines[0]!, 3)],
    });
    expect(draft.rows).toHaveLength(3);
    expect(draft.rows[0]!.pages).toEqual([1, 3]);
    // O código sem valor não ganha valor inventado: aparece como falta, e a soma é só a do que se sabe.
    expect(draft.rows[1]).toMatchObject({ effectiveAmount: null, effectiveDueOn: w.due(50), state: 'pending' });
    expect(draft.totals).toMatchObject({ codes: 3, identified: '2109.87', missingAmount: 1, ready: 2 });
    expect(draft.groups[0]!.state).toBe('blocked');
    expectProblem(await w.confirmRaw(draft), 422, 'finance.boleto_pending');

    // Fecha a tela; outra pessoa do Financeiro continua de onde parou, sem nenhum movimento financeiro.
    expect(await w.title(note.id)).toEqual(note);
    const list = await w.approver.get(`/finance/boleto-drafts?unitId=${w.unit}`);
    expect((list.body as { items: unknown[] }).items).toMatchObject([
      { id: draft.id, boletos: 3, files: 1, targetId: note.id },
    ]);
    const again = await w.draft(note.id, w.approver);
    expect(again.id).toBe(draft.id);
    expect(again.rows).toEqual(draft.rows);
    expect((await w.obligation(note.id)).drafts).toMatchObject([{ id: draft.id }]);

    draft = await w.save(again, {
      rows: again.rows.map((r) => (r.effectiveAmount === null ? { ...rowInput(r), amount: '1054.93' } : rowInput(r))),
    });
    expect(draft.totals).toMatchObject({ identified: '3164.80', missingAmount: 0, ready: 3 });
    const done = await w.confirm(draft);
    expect(done.outcomes[0]).toMatchObject({ balance: '3164.80', boletos: 3 });
    expect((await w.obligation(note.id)).parcels.map((p) => p.boleto?.source)).toEqual([
      'barcode',
      'barcode',
      'barcode',
    ]);
    // A conferência antiga não grava de novo.
    expectProblem(
      await w.admin.put(`/finance/boleto-drafts/${draft.id}`, { version: draft.version, rows: [] }),
      409,
      'finance.boleto_draft_closed',
    );
  });

  it('05: parcelas antes dos boletos, boleto único e boletos que chegam aos poucos', async () => {
    const note = await w.note(6001, '3000.00');
    const o = await w.obligation(note.id);
    const versions = (x: typeof o) => x.parcels.map((p) => ({ titleId: p.title.id, version: p.title.version }));
    const schedule = (x: typeof o, parcels: object[]) =>
      w.admin.post(`/finance/titles/${x.summary.id}/schedule`, { versions: versions(x), parcels }, chave());
    // Um centavo a menos não passa.
    const wrong = await schedule(o, [
      { dueOn: w.due(10), amount: '1000.00' },
      { dueOn: w.due(40), amount: '1999.99' },
    ]);
    expectProblem(wrong, 422, 'finance.schedule_total');
    const res = await schedule(o, [
      { dueOn: w.due(10), amount: '1000.00' },
      { dueOn: w.due(40), amount: '1000.00' },
      { dueOn: w.due(70), amount: '1000.00' },
    ]);
    expectStatus(res, 200);
    const planned = FinanceObligationSchema.parse(res.body);
    expect(planned).toMatchObject({
      withoutBoleto: '3000.00',
      withBoleto: '0.00',
      summary: { openAmount: '3000.00', parcels: 3 },
    });
    // A prévia antiga não vale mais.
    expectProblem(await schedule(o, [{ dueOn: null, amount: '3000.00' }]), 409, 'finance.preview_changed');

    // Chega só o segundo boleto: liga à parcela da mesma data, sem mudar valor nem aprovação.
    const ids = planned.parcels.map((p) => p.title.id);
    expectStatus(await w.approve(ids[1]!), 200);
    let draft = await w.save(await w.draft(note.id), {
      rows: [w.typed(boletoLine(w.due(40), 100_000, freeDigits(20)))],
    });
    expect(draft.groups[0]).toMatchObject({
      mode: 'attach',
      state: 'ready',
      approval: 'kept',
      withoutBoleto: '2000.00',
    });
    await w.confirm(draft);
    let now = await w.obligation(note.id);
    expect(now.parcels.map((p) => p.state)).toEqual(['without_boleto', 'with_boleto', 'without_boleto']);
    expect(now.parcels.map((p) => p.title.id)).toEqual(ids);
    expect(now).toMatchObject({ withBoleto: '1000.00', withoutBoleto: '2000.00', summary: { openAmount: '3000.00' } });
    expect((await w.title(ids[1]!)).status).toBe('approved');

    // Os outros dois juntos.
    draft = await w.save(await w.draft(note.id), {
      rows: [
        w.typed(boletoLine(w.due(70), 100_000, freeDigits(21))),
        w.typed(boletoLine(w.due(10), 100_000, freeDigits(22))),
      ],
    });
    await w.confirm(draft);
    now = await w.obligation(note.id);
    expect(now).toMatchObject({
      withoutBoleto: '0.00',
      canLink: false,
      summary: { parcelsWithBoleto: 3, openAmount: '3000.00' },
    });

    // Boleto único: completa a própria conta.
    const single = await w.note(6002, '800.00');
    draft = await w.save(await w.draft(single.id), { rows: [w.typed(boletoLine(w.due(25), 80_000, freeDigits(23)))] });
    await w.confirm(draft);
    expect(await w.title(single.id)).toMatchObject({ dueOn: w.due(25), amount: '800.00', installments: 1 });

    // Um boleto de 2/3 do saldo: o resto continua visível, contado uma vez, depois que a pessoa confirma.
    const staged = await w.note(6003, '900.00');
    draft = await w.save(await w.draft(staged.id), { rows: [w.typed(boletoLine(w.due(25), 60_000, freeDigits(24)))] });
    expect(draft.groups[0]).toMatchObject({ state: 'confirm', difference: '300.00', withoutBoleto: '300.00' });
    draft = await w.save(draft, {
      targets: [{ targetId: staged.id, acknowledged: [], confirmedRemainder: '300.00', reason: null }],
    });
    await w.confirm(draft);
    now = await w.obligation(staged.id);
    expect(now).toMatchObject({
      withBoleto: '600.00',
      withoutBoleto: '300.00',
      summary: { amount: '900.00', openAmount: '900.00' },
    });
    expect(now.parcels.map((p) => p.title.dueOn)).toEqual([w.due(25), null]);

    // O boleto do resto lançado à mão, sem o número da nota: aponta a parcela que o espera. Outro valor segue livre.
    const expense = (amount: string, extra: object = {}) =>
      w.admin.post(
        '/finance/titles',
        {
          direction: 'payable',
          unitId: w.unit,
          counterparty: { kind: 'supplier', supplierId: w.suppliers.get(SUPPLIER_CNPJ) },
          categoryId: w.categoryId,
          description: 'Boleto sem o número da nota',
          dueOn: w.due(40),
          amount,
          ...extra,
        },
        chave(),
      );
    const waiting = now.parcels.find((p) => p.title.dueOn === null)!.title.id;
    for (const amount of ['300.00', '900.00']) {
      expect(expectProblem(await expense(amount), 409, 'finance.possible_duplicate').existingId).toBe(waiting);
    }
    expectStatus(await expense('301.00'), 201);
    expectStatus(await expense('300.00', { acknowledgeDuplicate: true }), 201);
  });

  it('06: o pagamento parcial fica como está e só o saldo se distribui', async () => {
    const note = await w.note(7001, '1000.00');
    expectStatus(await w.approve(note.id), 200);
    const bank = await w.bank();
    expectStatus(await w.pay(bank, note.id, '300.00'), 201);
    const ledger = await w.ledger();
    let draft = await w.save(await w.draft(note.id), {
      rows: [
        w.typed(boletoLine(w.due(20), 35_000, freeDigits(30))),
        w.typed(boletoLine(w.due(50), 35_000, freeDigits(31))),
      ],
    });
    expect(draft.groups[0]).toMatchObject({
      openBefore: '700.00',
      openAfter: '700.00',
      newAmount: '700.00',
      difference: '0.00',
    });
    expect(draft.groups[0]!.parcels.map((p) => [p.state, p.amount])).toEqual([
      ['paid', '300.00'],
      ['new_boleto', '350.00'],
      ['new_boleto', '350.00'],
    ]);
    draft = await w.confirm(draft);
    const after = await w.obligation(note.id);
    expect(after.summary).toMatchObject({
      amount: '1000.00',
      settledAmount: '300.00',
      openAmount: '700.00',
      status: 'partially_settled',
    });
    expect(after.parcels.map((p) => [p.state, p.title.amount, p.title.status])).toEqual([
      ['paid', '300.00', 'settled'],
      ['with_boleto', '350.00', 'open'],
      ['with_boleto', '350.00', 'open'],
    ]);
    expect(await w.ledger()).toEqual(ledger);
    const paid = await w.title(note.id);
    expect(paid.settlements).toHaveLength(1);
    expect(paid.settlements[0]).toMatchObject({ principal: '300.00', reversed: null });
    // A baixa continua estornável, e a parcela volta a dever só o que foi pago nela.
    expectStatus(
      await w.approver.post(
        `/finance/settlements/${paid.settlements[0]!.id}/reversal`,
        { reason: 'Lançada errado' },
        chave(),
      ),
      200,
    );
    expect((await w.obligation(note.id)).summary).toMatchObject({ amount: '1000.00', openAmount: '1000.00' });
  });

  it('07: o mesmo boleto não entra duas vezes, por nenhum caminho', async () => {
    const note = await w.note(4521, '3164.80');
    const other = await w.note(4599, '1054.93');
    const file = w.pdf([...three(), three()[0]!]);
    let draft = await w.addFile((await w.draft()).id, file);
    // A página repetida conta uma vez.
    expect(draft.rows).toHaveLength(3);
    expect(draft.rows[0]!.pages).toEqual([1, 4]);
    expect(draft.totals.identified).toBe('3164.80');
    // O mesmo PDF, com outro nome, na mesma conferência.
    draft = await w.addFile(draft.id, file, 'segunda via.pdf');
    expect(draft.files).toHaveLength(1);
    expect(draft.rows).toHaveLength(3);
    await w.confirm(draft);
    const linked = await w.obligation(note.id);

    // De novo, em outra conferência, com outro nome: já vinculado, sem nada a confirmar.
    draft = await w.addFile((await w.draft()).id, file, 'renomeado.pdf');
    expect(draft.rows.map((r) => r.state)).toEqual(['linked', 'linked', 'linked']);
    expect(draft.rows[0]!.linkedTo?.obligationId).toBe(note.id);
    expect(draft.files[0]!.storedIn?.obligationId).toBe(note.id);
    expect(draft.groups).toEqual([]);

    // Digitado em outra conta: avisa e não muda de lugar.
    const line = boletoLine(three()[0]!.dueOn, 105_493, three()[0]!.free);
    draft = await w.save(await w.draft(other.id), { rows: [w.typed(line)] });
    expect(issues(draft)).toEqual(expect.arrayContaining(['linked_elsewhere']));
    expect(draft.groups).toEqual([]);

    // Pelo lançamento de sempre, pela edição da conta e pelo vínculo da tela anterior.
    const create = await w.admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: w.unit,
        counterparty: { kind: 'supplier', supplierId: w.suppliers.get(SUPPLIER_CNPJ) },
        categoryId: w.categoryId,
        documentNumber: '4521',
        description: 'A mesma nota de novo',
        dueOn: w.due(20),
        amount: '3164.80',
      },
      chave(),
    );
    const duplicate = expectProblem(create, 409, 'finance.possible_duplicate');
    expect(linked.parcels.map((p) => p.title.id)).toContain(duplicate.existingId);
    const { version } = await w.title(other.id);
    expectProblem(
      await w.admin.patch(`/finance/titles/${other.id}`, { version, paymentCode: line }),
      409,
      'finance.payment_code_in_use',
    );
    expect(await w.obligation(note.id)).toEqual(linked);
  });

  it('08: a divergência para o vínculo e diz o que é', async () => {
    const note = await w.note(8001, '1000.00');
    const line = (cents: number, n: number) => boletoLine(w.due(20), cents, freeDigits(n));
    let draft = await w.draft(note.id);
    // Um centavo a mais.
    draft = await w.save(draft, { rows: [w.typed(line(100_001, 40))] });
    expect(draft.groups[0]).toMatchObject({ state: 'blocked', difference: '-0.01' });
    expect(issues(draft)).toContain('exceeds_balance');
    // O centavo a mais só passa declarado como acréscimo, com o motivo; o saldo da compra não muda.
    draft = await w.save(draft, { rows: [{ ...rowInput(draft.rows[0]!), interest: '0.01' }] });
    expect(issues(draft)).toContain('adjustment_reason');
    draft = await w.save(draft, {
      rows: [{ ...rowInput(draft.rows[0]!), differenceReason: 'Arredondamento do banco' }],
    });
    expect(draft.groups[0]).toMatchObject({ state: 'ready', newAmount: '1000.00', difference: '0.00' });

    // Código com dígito errado, sem invenção.
    draft = await w.save(draft, { rows: [w.typed(line(100_000, 41).replace(/^.{5}/, (h) => `${h.slice(0, 4)}8`))] });
    expect(draft.rows[0]).toMatchObject({ codeState: 'invalid', effectiveAmount: null });
    expect(draft.groups[0]!.state).toBe('blocked');

    // Outro beneficiário: pede a conferência e o motivo, e a conta volta para a aprovação de outra pessoa.
    draft = await w.save(draft, {
      rows: [w.typed(line(100_000, 42), { beneficiaryCnpj: OTHER_SUPPLIER_CNPJ, beneficiaryName: 'Outra Empresa' })],
    });
    expect(issues(draft)).toContain('beneficiary_differs');
    expect(draft.groups[0]!.state).toBe('confirm');
    draft = await w.save(draft, {
      rows: [{ ...rowInput(draft.rows[0]!), acknowledged: ['beneficiary_differs'] }],
    });
    expect(draft.groups[0]!.state).toBe('confirm');
    draft = await w.save(draft, {
      targets: [
        { targetId: note.id, acknowledged: [], confirmedRemainder: null, reason: 'O fornecedor cedeu o título' },
      ],
    });
    expect(draft.groups[0]).toMatchObject({ state: 'ready', approval: 'pending' });

    // Duas datas: a do código e a impressa.
    const two = await w.addFile(
      (await w.draft()).id,
      w.pdf([{ dueOn: w.due(20), cents: 100_000, free: freeDigits(43), number: '8001', printedDue: w.due(22) }]),
    );
    expect(two.rows[0]!.issues).toMatchObject([
      { code: 'due_conflict', level: 'confirm', detail: expect.stringMatching(/Impresso.*Código/) as unknown },
    ]);

    // Conta paga e conta cancelada aparecem, mas não recebem boleto.
    expectStatus(await w.approve(note.id), 200);
    const bank = await w.bank();
    expectStatus(await w.pay(bank, note.id, '1000.00'), 201);
    draft = await w.save(await w.draft(note.id), { rows: [w.typed(line(100_000, 44))] });
    expect(issues(draft)).toContain('target_settled');
    expect(draft.groups[0]!.state).toBe('blocked');
    const manual = await w.admin.post(
      '/finance/titles',
      {
        direction: 'payable',
        unitId: w.unit,
        counterparty: { kind: 'other', name: 'Fornecedor avulso' },
        categoryId: w.categoryId,
        documentNumber: 'NF 88',
        description: 'Compra cancelada',
        dueOn: w.due(20),
        amount: '50.00',
      },
      chave(),
    );
    expectStatus(manual, 201);
    const cancelled = (manual.body as { items: { id: string; version: number }[] }).items[0]!;
    expectStatus(
      await w.approver.post(
        `/finance/titles/${cancelled.id}/cancel`,
        { version: cancelled.version, reason: 'Não veio' },
        chave(),
      ),
      200,
    );
    draft = await w.save(await w.draft(cancelled.id), {
      rows: [w.typed(boletoLine(w.due(20), 5_000, freeDigits(45)))],
    });
    expect(issues(draft)).toContain('target_cancelled');
    expectProblem(await w.confirmRaw(draft), 422, 'finance.boleto_pending');
    expect((await w.title(cancelled.id)).status).toBe('cancelled');
  });

  it('09: um arquivo com boletos de duas notas e um sem destino', async () => {
    const [a, b] = [await w.note(9001, '700.00'), await w.note(9002, '350.00')];
    const file = w.pdf([
      { dueOn: w.due(20), cents: 35_000, free: freeDigits(50), number: '9001-1' },
      { dueOn: w.due(50), cents: 35_000, free: freeDigits(51), number: '9001-2' },
      { dueOn: w.due(20), cents: 35_000, free: freeDigits(52), number: '9002' },
      { dueOn: w.due(20), cents: 12_345, free: freeDigits(53), number: '77777' },
    ]);
    let draft = await w.addFile((await w.draft()).id, file);
    expect(draft.groups.map((g) => [g.target.documentNumber, g.rowIds.length, g.state])).toEqual([
      ['9001', 2, 'ready'],
      ['9002', 1, 'ready'],
    ]);
    expect(draft.unassigned).toHaveLength(1);
    expect(draft.unassigned[0]!.rowIds).toEqual([draft.rows[3]!.id]);
    draft = await w.confirm(draft);
    // O que ficou sem destino continua guardado para conferir.
    expect(draft).toMatchObject({ status: 'open', rows: [{ documentRef: '77777' }], groups: [] });
    expect(draft.outcomes.map((x) => [x.target.documentNumber, x.balance])).toEqual([
      ['9001', '700.00'],
      ['9002', '350.00'],
    ]);
    expect(amounts((await w.obligation(a.id)).parcels)).toEqual(['350.00', '350.00']);
    expect(amounts((await w.obligation(b.id)).parcels)).toEqual(['350.00']);
    expect((await w.summary()).open.amount).toBe('1050.00');
  });

  it('10: duas pessoas, resposta perdida, falha no meio e pagamento durante a prévia', async () => {
    const note = await w.note(4521, '3164.80');
    const ledger = await w.ledger();
    const file = w.pdf(three());
    const first = await w.addFile((await w.draft()).id, file);
    const second = await w.addFile((await w.draft(note.id)).id, file);
    expect(second.id).not.toBe(first.id);
    const [key, results] = [chave(), []] as [ReturnType<typeof chave>, unknown[]];
    // As duas conferências e um clique duplo ao mesmo tempo: uma só vincula.
    const answers = await Promise.all([w.confirmRaw(first, key), w.confirmRaw(second), w.confirmRaw(first, chave())]);
    results.push(...answers.map((r) => r.status));
    expect(answers.filter((r) => r.status === 200).length).toBeGreaterThanOrEqual(1);
    for (const r of answers.filter((x) => x.status !== 200)) {
      expect(r.status).toBe(409);
      expect(['finance.preview_changed', 'finance.payment_code_in_use']).toContain((r.body as { code: string }).code);
    }
    const after = await w.obligation(note.id);
    expect(after.operations).toHaveLength(1);
    expect(amounts(after.parcels)).toEqual(['1054.93', '1054.93', '1054.94']);
    expect(await w.ledger()).toEqual(ledger);
    // A resposta se perdeu: a mesma chave devolve o que já foi feito.
    const winner = answers[0].status === 200 ? first : second;
    if (winner === first) {
      const again = await w.confirmRaw(first, key);
      expectStatus(again, 200);
      expect((again.body as BoletoDraft).outcomes).toHaveLength(1);
    }

    // Falha no segundo vínculo (o código entrou em outra conta depois da prévia): nada da conferência é gravado.
    const [a, b] = [await w.note(9101, '400.00'), await w.note(9102, '500.00')];
    const intruder = await w.note(9103, '500.00');
    let draft = await w.save(await w.draft(), {
      rows: [
        w.typed(boletoLine(w.due(20), 40_000, freeDigits(60)), { targetId: a.id }),
        w.typed(boletoLine(w.due(20), 50_000, freeDigits(61)), { targetId: b.id }),
      ],
    });
    expect(draft.groups.map((g) => g.state)).toEqual(['ready', 'ready']);
    const { version } = await w.title(intruder.id);
    expectStatus(
      await w.admin.patch(`/finance/titles/${intruder.id}`, {
        version,
        paymentCode: boletoLine(w.due(20), 50_000, freeDigits(61)),
      }),
      200,
    );
    expectProblem(await w.confirmRaw(draft), 409, 'finance.preview_changed');
    expect(await w.title(a.id)).toMatchObject({ dueOn: null, paymentCode: null });

    // Pagamento durante a prévia: a confirmação para, e a prévia nova mostra o saldo de agora.
    draft = await w.save(await w.draft(a.id), { rows: [w.typed(boletoLine(w.due(20), 40_000, freeDigits(62)))] });
    expectStatus(await w.approve(a.id), 200);
    const bank = await w.bank();
    expectStatus(await w.pay(bank, a.id, '100.00'), 201);
    expectProblem(await w.confirmRaw(draft), 409, 'finance.preview_changed');
    draft = await w.reopen(draft.id);
    expect(draft.groups[0]).toMatchObject({ openBefore: '300.00', state: 'blocked' });
  });

  it('11: troca o boleto vencido, desfaz o vínculo errado e não mexe em parcela paga', async () => {
    const note = await w.note(4521, '3164.80');
    const original = await w.obligation(note.id);
    await w.confirm(await w.addFile((await w.draft()).id, w.pdf(three())));
    let o = await w.obligation(note.id);

    // Troca: o boleto novo cobra juros, e a parcela não muda de valor.
    const target = o.parcels[0]!;
    const replacement = (body: object, id = target.boleto!.id) =>
      w.admin.post(
        `/finance/boletos/${id}/replacement`,
        { version: target.title.version, dueOn: w.due(35), reason: 'Segunda via', ...body },
        chave(),
      );
    const newLine = boletoLine(w.due(35), 106_493, freeDigits(70));
    expectProblem(await replacement({ paymentCode: newLine }), 400, 'validation_failed');
    const replaced = await replacement({ paymentCode: newLine, interest: '10.00' });
    expectStatus(replaced, 200);
    o = FinanceObligationSchema.parse(replaced.body);
    expect(o.summary).toMatchObject({ amount: '3164.80', openAmount: '3164.80' });
    expect(o.parcels[0]).toMatchObject({
      title: { amount: '1054.93', dueOn: w.due(35) },
      boleto: { amount: '1064.93', interest: '10.00', principal: '1054.93' },
    });
    expect(o.endedBoletos).toMatchObject([{ status: 'replaced', ended: { reason: 'Segunda via' } }]);

    // Desfaz a troca: volta o boleto anterior.
    const undo = (id: string, b = w.admin) =>
      b.post(`/finance/title-operations/${id}/undo`, { reason: 'Engano' }, chave());
    const [swap, link] = o.operations;
    expect(o.operations.map((x) => x.canUndo)).toEqual([true, false]);
    expectProblem(await undo(link!.id), 409, 'finance.operation_not_last');
    expectStatus(await undo(swap!.id), 200);
    o = await w.obligation(note.id);
    expect(o.parcels[0]).toMatchObject({
      title: { dueOn: w.due(20) },
      boleto: { amount: '1054.93', status: 'active' },
    });
    expectProblem(await undo(swap!.id), 409, 'finance.operation_undone');

    // Desfaz o vínculo inteiro: uma conta só, sem vencimento, com o mesmo valor; o histórico fica.
    expectStatus(await undo(link!.id), 200);
    o = await w.obligation(note.id);
    expect(o.summary).toMatchObject({ ...original.summary, status: o.summary.status });
    expect(o.parcels).toHaveLength(1);
    expect(o.parcels[0]).toMatchObject({
      state: 'without_boleto',
      title: { id: note.id, dueOn: null, amount: '3164.80' },
    });
    expect(o.endedBoletos.every((b) => b.status !== 'active')).toBe(true);
    expect(o.operations).toHaveLength(4);

    // Vincula de novo (o boleto já desvinculado pede confirmação), paga uma parcela e tenta mexer nela.
    let draft = await w.addFile((await w.draft()).id, w.pdf(three()));
    expect(issues(draft)).toContain('previously_replaced');
    draft = await w.save(draft, {
      rows: draft.rows.map((r) => ({ ...rowInput(r), acknowledged: ['previously_replaced'] })),
    });
    await w.confirm(draft);
    o = await w.obligation(note.id);
    const paid = o.parcels[0]!;
    expectStatus(await w.approve(paid.title.id), 200);
    const bank = await w.bank();
    expectStatus(await w.pay(bank, paid.title.id, '1054.93'), 201);
    o = await w.obligation(note.id);
    expect(o.operations[0]!.canUndo).toBe(false);
    expectProblem(await undo(o.operations[0]!.id), 409, 'finance.boleto_paid');
    const paidNow = o.parcels[0]!;
    expectProblem(
      await w.admin.post(
        `/finance/boletos/${paidNow.boleto!.id}/removal`,
        { version: paidNow.title.version, reason: 'Engano' },
        chave(),
      ),
      409,
      'finance.boleto_paid',
    );
    // A parcela ainda sem pagamento pode perder o boleto errado e continua devendo o mesmo.
    const open = o.parcels[1]!;
    const removed = await w.admin.post(
      `/finance/boletos/${open.boleto!.id}/removal`,
      { version: open.title.version, reason: 'Boleto de outra compra' },
      chave(),
    );
    expectStatus(removed, 200);
    expect(FinanceObligationSchema.parse(removed.body)).toMatchObject({
      withoutBoleto: '1054.93',
      summary: { amount: '3164.80', openAmount: '2109.87' },
    });
  });

  it('11b: cada desfazer devolve exatamente o boleto de antes, e nunca deixa na conta o código de um desfeito', async () => {
    const undo = (id: string) => w.admin.post(`/finance/title-operations/${id}/undo`, { reason: 'Engano' }, chave());
    const remove = async (noteId: string, at = 0) => {
      const p = (await w.obligation(noteId)).parcels[at]!;
      expectStatus(
        await w.admin.post(
          `/finance/boletos/${p.boleto!.id}/removal`,
          { version: p.title.version, reason: 'Boleto errado' },
          chave(),
        ),
        200,
      );
    };
    const tail = (line: string) => line.slice(-6);
    const [b1, b3] = [boletoLine(w.due(20), 90_000, freeDigits(1)), boletoLine(w.due(40), 90_000, freeDigits(3))];

    // Vincular um, tirar, vincular outro: os dois desfazimentos voltam ao primeiro, com a data dele.
    const single = await w.note(5001, '900.00');
    await w.confirm(await w.save(await w.draft(single.id), { rows: [w.typed(b1)] }));
    await remove(single.id);
    await w.confirm(await w.save(await w.draft(single.id), { rows: [w.typed(b3)] }));
    let o = await w.obligation(single.id);
    expectStatus(await undo(o.operations[0]!.id), 200);
    expectStatus(await undo(o.operations[1]!.id), 200);
    o = await w.obligation(single.id);
    expect(o.parcels).toMatchObject([
      { title: { dueOn: w.due(20) }, boleto: { codeTail: tail(b1), status: 'active' } },
    ]);

    // Duas trocas em parcelas diferentes, desfeitas na ordem inversa: cada parcela recebe o seu de volta.
    const pair = await w.note(5002, '1000.00');
    const [p1, p2] = [boletoLine(w.due(20), 50_000, freeDigits(11)), boletoLine(w.due(50), 50_000, freeDigits(12))];
    await w.confirm(await w.save(await w.draft(pair.id), { rows: [w.typed(p1), w.typed(p2)] }));
    for (const [i, free] of [21, 22].entries()) {
      const p = (await w.obligation(pair.id)).parcels[i]!;
      const body = {
        version: p.title.version,
        dueOn: w.due(70 + i),
        paymentCode: boletoLine(w.due(70 + i), 50_000, freeDigits(free)),
        reason: 'Segunda via',
      };
      // A data diferente da do código para e pede a conferência.
      const path = `/finance/boletos/${p.boleto!.id}/replacement`;
      expectProblem(await w.admin.post(path, { ...body, dueOn: w.due(90) }, chave()), 400, 'validation_failed');
      expectStatus(await w.admin.post(path, body, chave()), 200);
    }
    o = await w.obligation(pair.id);
    expectStatus(await undo(o.operations[0]!.id), 200);
    expectStatus(await undo(o.operations[1]!.id), 200);
    o = await w.obligation(pair.id);
    expect(o.parcels.map((p) => [p.title.dueOn, p.boleto?.codeTail])).toEqual([
      [w.due(20), tail(p1)],
      [w.due(50), tail(p2)],
    ]);

    // A conta com código próprio, dividida pelo documento: ao desfazer, não fica com o código de uma parcela.
    const coded = await w.note(5003, '900.00', { reviewed: false });
    const patch = (id: string, body: object) => w.admin.patch(`/finance/titles/${id}`, body);
    expectStatus(
      await patch(coded.id, {
        version: coded.version,
        paymentCode: boletoLine(w.due(15), 90_000, freeDigits(31)),
      }),
      200,
    );
    const parcels = [1, 2, 3].map((n) => ({
      dueOn: w.due(30 * n),
      amount: '300.00',
      paymentCode: boletoLine(w.due(30 * n), 30_000, freeDigits(40 + n)),
    }));
    const titles = [{ titleId: coded.id, version: (await w.title(coded.id)).version, parcels }];
    expectStatus(await w.admin.post('/finance/titles/link-document', { titles, documentNumber: null }, chave()), 200);
    o = await w.obligation(coded.id);
    expect(o.parcels).toHaveLength(3);
    expectStatus(await undo(o.operations[0]!.id), 200);
    const back = await w.title(coded.id);
    expect(back).toMatchObject({ amount: '900.00', paymentCode: null });

    // O código digitado depois de parcelar não some num desfazer: ele trava.
    const manual = await w.note(5004, '900.00');
    const { version } = await w.title(manual.id);
    expectStatus(
      await w.admin.post(
        `/finance/titles/${manual.id}/schedule`,
        {
          versions: [{ titleId: manual.id, version }],
          parcels: parcels.map(({ dueOn, amount }) => ({ dueOn, amount })),
        },
        chave(),
      ),
      200,
    );
    o = await w.obligation(manual.id);
    expect(o.operations[0]!.canUndo).toBe(true);
    const first = o.parcels[0]!.title;
    const typed = boletoLine(w.due(30), 30_000, freeDigits(51));
    expectStatus(await patch(first.id, { version: first.version, paymentCode: typed }), 200);
    expect((await w.obligation(manual.id)).operations[0]!.canUndo).toBe(false);
    expectProblem(await undo(o.operations[0]!.id), 409, 'finance.operation_not_last');
    expect((await w.title(first.id)).paymentCode).toBe(typed);
  });

  it('11c: as outras telas não passam por cima do boleto: nem o código da conta aprovada, nem o valor da conta a conferir', async () => {
    const { browser: writer } = await createUser(
      w.t,
      w.admin,
      {
        memberships: [
          {
            roleId: await (async () => {
              const role = await w.admin.post('/roles', {
                name: 'Lança sem aprovar',
                scope: 'unit',
                permissions: ['finance.read', 'finance.write'],
              });
              expectStatus(role, 201);
              return (role.body as { id: string }).id;
            })(),
            unitId: w.unit,
          },
        ],
      },
      { login: true },
    );
    const approved = await w.note(5101, '900.00');
    await w.confirm(
      await w.save(await w.draft(approved.id), { rows: [w.typed(boletoLine(w.due(20), 90_000, freeDigits(1)))] }),
    );
    expectStatus(await w.approve(approved.id), 200);
    const { version } = await w.title(approved.id);
    const other = boletoLine(w.due(25), 90_000, freeDigits(2));
    for (const paymentCode of [other, null]) {
      expectProblem(
        await writer!.patch(`/finance/titles/${approved.id}`, { version, paymentCode }),
        403,
        'access.forbidden',
      );
    }
    const parcels = [{ dueOn: w.due(25), amount: '900.00', paymentCode: other }];
    expectProblem(
      await writer!.post(
        '/finance/titles/link-document',
        { titles: [{ titleId: approved.id, version, parcels }], documentNumber: null },
        chave(),
      ),
      403,
      'access.forbidden',
    );
    expect((await w.obligation(approved.id)).parcels[0]).toMatchObject({ boleto: { status: 'active' } });

    // A conta a conferir ainda muda de valor: o boleto do valor antigo deixa de valer, e o razão continua certo.
    const reviewing = await w.note(5102, '900.00', { reviewed: false });
    await w.confirm(
      await w.save(await w.draft(reviewing.id), { rows: [w.typed(boletoLine(w.due(20), 90_000, freeDigits(3)))] }),
    );
    const now = await w.title(reviewing.id);
    expectStatus(
      await w.admin.patch(`/finance/titles/${reviewing.id}`, { version: now.version, amount: '890.00' }),
      200,
    );
    const o = await w.obligation(reviewing.id);
    expect(o.parcels[0]).toMatchObject({ title: { amount: '890.00' }, boleto: null });
    expect(o.endedBoletos).toMatchObject([{ status: 'undone', ended: { reason: 'O valor da conta mudou' } }]);

    // A função do banco faz uma coisa por vez: pedir nova aprovação não abre caminho para mudar o valor.
    const app = createAppClient(1);
    const { id: userId } = await w.inT((tx) => tx.user.findFirstOrThrow({ select: { id: true } }));
    const call = (change: object) =>
      app.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('app.tenant_id', ${w.net.tenantId}, true), set_config('app.user_id', ${userId}, true)`;
        await tx.$queryRaw`SELECT finance_title_reschedule(${approved.id}::uuid, ${JSON.stringify([change])}::jsonb, 'Teste')::text[]`;
      });
    for (const change of [
      { id: approved.id, version, reapprove: true, amount: '1.00' },
      { id: approved.id, version, reapprove: true, cancel: true },
      { from: approved.id, reapprove: true, amount: '1.00', dueOn: null, code: null },
      { id: approved.id, version },
    ])
      await expect(call(change)).rejects.toThrow(/finance_schedule_locked/);
    await app.$disconnect();
  });

  it('12: quem não lança na unidade não vê nem vincula, e a lista e os filtros continuam certos', async () => {
    const note = await w.note(4521, '3164.80');
    const draft = await w.addFile((await w.draft()).id, w.pdf(three()));
    const roles = await systemRoleIds(owner, w.net.tenantId);
    const elsewhere = w.net.units.find((u) => u.id !== w.unit)!.id;
    // Quem lança no financeiro, mas em outra unidade.
    const role = await w.admin.post('/roles', {
      name: 'Financeiro de uma unidade',
      scope: 'unit',
      permissions: ['finance.read', 'finance.write'],
    });
    expectStatus(role, 201);
    const { browser: outsider } = await createUser(
      w.t,
      w.admin,
      { memberships: [{ roleId: (role.body as { id: string }).id, unitId: elsewhere }] },
      { login: true },
    );
    expectProblem(await outsider!.get(`/finance/boleto-drafts/${draft.id}`), 404, 'resource.not_found');
    expectProblem(
      await outsider!.get(`/finance/boleto-drafts/${draft.id}/files/${draft.files[0]!.id}/file`),
      404,
      'resource.not_found',
    );
    expectProblem(await w.confirmRaw(draft, chave(), outsider!), 404, 'resource.not_found');
    // A conferência de uma unidade não aponta para a conta de outra: o número e o fornecedor não aparecem do outro lado.
    const own = await outsider!.post('/finance/boleto-drafts', { unitId: elsewhere, targetId: null }, chave());
    expectStatus(own, 201);
    const { id: ownId, version: ownVersion } = own.body as { id: string; version: number };
    const point = (b: typeof outsider) =>
      b!.put(`/finance/boleto-drafts/${ownId}`, { version: ownVersion, targetId: note.id, rows: [], targets: [] });
    expectProblem(await point(outsider), 404, 'resource.not_found');
    expectProblem(await point(w.admin), 400, 'validation_failed');
    expectProblem(await outsider!.get(`/finance/titles/${note.id}/obligation`), 404, 'resource.not_found');
    expectProblem(
      await outsider!.post(
        `/finance/titles/${note.id}/schedule`,
        { versions: [{ titleId: note.id, version: 1 }], parcels: [{ dueOn: null, amount: '3164.80' }] },
        chave(),
      ),
      404,
      'resource.not_found',
    );
    const { browser: reader } = await createUser(
      w.t,
      w.admin,
      { memberships: [{ roleId: roles.auditor, unitId: null }] },
      { login: true },
    );
    expectStatus(await reader!.get(`/finance/titles/${note.id}/obligation`), 200);
    expectProblem(await w.confirmRaw(draft, chave(), reader!), 403, 'access.forbidden');

    await w.confirm(draft);
    const page = async (query: string) =>
      FinanceTitlePageSchema.parse((await w.admin.get(`/finance/titles?direction=payable&${query}`)).body).items;
    expect(await page('openOnly=true&limit=50')).toHaveLength(3);
    const file = (await w.obligation(note.id)).parcels[0]!.boleto!.attachmentId!;
    expectStatus(await w.admin.get(`/finance/titles/attachments/${file}/file`), 200);
  });
});
