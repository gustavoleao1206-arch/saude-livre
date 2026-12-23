import { describe, expect, it } from 'vitest';
import {
  BoletoDraftRowInputSchema,
  type BoletoDraftRowInput,
  BoletoDraftTargetSchema,
  type BoletoDraftTarget,
  BOLETO_ISSUE_LABELS,
  BOLETO_ISSUES,
} from './boleto-linking.js';
import {
  type BoletoPlanInput,
  type BoletoPlanObligation,
  type BoletoPlanTitle,
  type BoletoReadings,
  boletoParcelNumber,
  describeBoletoPlan,
  documentNumberKey,
  NO_BOLETO_READINGS,
  obligationStatus,
  planBoletoLinks,
  sameDocumentNumber,
} from './boleto-plan.js';
import { moneyToCents } from './money.js';

/** Tudo sintético: fornecedores, notas e códigos inventados. */
const TODAY = '2026-12-23';
const SUPPLIER = '11444777000161';
const OTHER_SUPPLIER = '11222333000181';
const CLINIC = '33000167000101';
const OTHER_CLINIC = '60746948000112';
const UNIT = '018f0000-0000-7000-8000-0000000000aa';
const uid = (n: number) => `018f0000-0000-7000-8000-${String(n).padStart(12, '0')}`;

function barcode(dueOn: string | null, cents: number, free = 1): string {
  const factor = dueOn
    ? 1000 + (Date.parse(`${dueOn}T00:00:00Z`) - Date.parse('2025-02-22T00:00:00Z')) / 86_400_000
    : 0;
  const body = `3419${String(factor).padStart(4, '0')}${String(cents).padStart(10, '0')}${String(free).padStart(25, '1')}`;
  let total = 0;
  for (let i = body.length - 1, w = 2; i >= 0; i--, w = w === 9 ? 2 : w + 1) total += Number(body[i]) * w;
  const dv = 11 - (total % 11);
  return `${body.slice(0, 4)}${String(dv === 0 || dv >= 10 ? 1 : dv)}${body.slice(4)}`;
}

const title = (n: number, amount: string, extra: Partial<BoletoPlanTitle> = {}): BoletoPlanTitle => ({
  id: uid(n),
  number: 1,
  amount: moneyToCents(amount),
  settled: 0n,
  writtenOff: 0n,
  withheld: 0n,
  dueOn: null,
  status: 'open',
  approvalRequired: true,
  version: 1,
  barcode: null,
  boleto: false,
  ...extra,
});
const account = (titles: BoletoPlanTitle[], extra: Partial<BoletoPlanObligation> = {}): BoletoPlanObligation => ({
  id: titles[0]!.id,
  unitId: UNIT,
  entityCnpj: CLINIC,
  supplierCnpj: SUPPLIER,
  documentNumber: '4521',
  series: '1',
  nfeKey: null,
  origin: 'stock_receipt',
  recurring: false,
  issuedOn: '2026-12-01',
  titles,
  ...extra,
});
let next = 500;
const row = (code: string, extra: Partial<BoletoDraftRowInput> = {}, read: Partial<BoletoReadings> = {}) => ({
  ...BoletoDraftRowInputSchema.parse({ id: uid(++next), source: 'text', code, ...extra }),
  read: { ...NO_BOLETO_READINGS, ...read },
});
const plan = (input: Partial<BoletoPlanInput> & { targetsInput?: BoletoDraftTarget[] }) =>
  planBoletoLinks({
    rows: [],
    obligations: [],
    unitId: UNIT,
    targetId: null,
    targets: (input.targetsInput ?? []).map((t) => BoletoDraftTargetSchema.parse(t)),
    links: [],
    ended: new Set(),
    today: TODAY,
    ...input,
  });
const codes = (issues: readonly { code: string; level: string; acknowledged: boolean }[], level?: string) =>
  issues.filter((i) => !level || i.level === level).map((i) => i.code);

const THREE = [
  { dueOn: '2027-01-15', cents: 105493 },
  { dueOn: '2027-02-15', cents: 105493 },
  { dueOn: '2027-03-15', cents: 105494 },
];
const proven = { beneficiaryCnpj: SUPPLIER, documentRef: '4521', payerCnpj: CLINIC };

describe('0.94.0 (ADR-0071): a prévia dos boletos', () => {
  it('o número da nota e a parcela saem de várias formas escritas', () => {
    expect(['000.004.521', 'NF 4521', '4521/1', '4521-2'].map(documentNumberKey)).toEqual(Array(4).fill('4521'));
    expect(documentNumberKey('sem número')).toBeNull();
    expect(boletoParcelNumber('2/3', null)).toBe(2);
    expect(boletoParcelNumber('Parcela 002', null)).toBe(2);
    expect(boletoParcelNumber(null, '4521/3')).toBe(3);
    expect(boletoParcelNumber(null, '4521')).toBeNull();
    expect(Object.keys(BOLETO_ISSUE_LABELS).sort()).toEqual([...BOLETO_ISSUES].sort());
  });

  it('o mesmo número de nota vale escrito de vários jeitos; competências diferentes não são a mesma conta', () => {
    for (const [a, b] of [
      ['4521', 'NF-e 04.521'],
      ['4521', '4521/1'],
      ['NF 4521/2', '4521-2'],
    ] as const)
      expect(sameDocumentNumber(a, b)).toBe(true);
    for (const [a, b] of [
      ['4521', '4522'],
      ['Fatura 2026/11', 'Fatura 2026/12'],
      ['4521/1', '4521/2'],
      ['4521', null],
      [null, null],
      ['sem número', 'sem número'],
    ] as const)
      expect(sameDocumentNumber(a, b)).toBe(false);
  });

  it('a prova confere o número inteiro: a fatura do mês passado não recebe o boleto deste mês', () => {
    const code = barcode('2027-01-15', 105493);
    const invoice = account([title(1, '1054.93')], { documentNumber: 'Fatura 2026/11' });
    const p = plan({ rows: [row(code, { ...proven, documentRef: '2026/12' })], obligations: [invoice] });
    expect(p.groups).toEqual([]);
    // Continua como sugestão, e escolher mesmo assim pede a confirmação da divergência.
    expect(p.unassigned[0]!.candidates[0]!.reasons).toEqual(['same_supplier', 'sum_is_balance', 'no_due_date']);
    const chosen = plan({
      rows: [row(code, { ...proven, documentRef: '2026/12', targetId: invoice.id })],
      obligations: [invoice],
    });
    expect(codes(chosen.groups[0]!.issues, 'confirm')).toEqual(['reference_differs']);
    // Contas lançadas uma por parcela: cada boleto acha a sua.
    const [one, two] = [1, 2].map((n) => account([title(n, '1054.93')], { documentNumber: `4521/${String(n)}` }));
    const own = plan({ rows: [row(code, { ...proven, documentRef: '4521/2' })], obligations: [one!, two!] });
    expect(own.groups.map((g) => g.obligation.id)).toEqual([two!.id]);
  });

  it('a nota que a pessoa recusou não volta sozinha nem como sugestão, mas ainda pode ser escolhida', () => {
    const code = barcode('2027-01-15', 105493);
    const nota = account([title(1, '1054.93')]);
    const rejectedIds = [nota.id];
    expect(plan({ rows: [row(code, proven)], obligations: [nota] }).groups).toHaveLength(1);
    const refused = plan({ rows: [row(code, { ...proven, rejectedIds })], obligations: [nota] });
    expect(refused.groups).toEqual([]);
    expect(refused.unassigned).toMatchObject([{ candidates: [] }]);
    const chosen = plan({ rows: [row(code, { ...proven, rejectedIds, targetId: nota.id })], obligations: [nota] });
    expect(chosen.groups).toMatchObject([{ identification: 'person', state: 'ready' }]);
  });

  it('só o fornecedor sugere pouco: as três contas mais novas que esperam boleto e onde ele cabe', () => {
    const at = (n: number, amount: string, extra: Partial<BoletoPlanObligation> = {}, t = {}) =>
      account([title(n, amount, t)], {
        documentNumber: String(9000 + n),
        issuedOn: `2026-12-${String(n + 10)}`,
        ...extra,
      });
    const notes = [
      at(1, '500.00'),
      at(2, '600.00'),
      at(3, '700.00'),
      at(4, '800.00'),
      at(5, '50.00'),
      at(6, '900.00', {}, { dueOn: '2027-01-05' }),
    ];
    const code = barcode('2027-01-15', 12345);
    const ids = (rows: BoletoPlanInput['rows'], obligations = notes) =>
      plan({ rows, obligations }).unassigned[0]!.candidates.map((c) => c.obligation.id);
    expect(ids([row(code, { beneficiaryCnpj: SUPPLIER })])).toEqual([uid(4), uid(3), uid(2)]);
    // Com o valor a favor de uma, as outras do fornecedor saem da frente.
    expect(ids([row(code, { beneficiaryCnpj: SUPPLIER })], [...notes, at(7, '123.45')])).toEqual([uid(7)]);
    expect(ids([row(barcode('2027-01-15', 999_999), { beneficiaryCnpj: SUPPLIER })])).toEqual([]);
  });

  it('o código que já está na parcela com outra data pede a conferência do vencimento', () => {
    const code = barcode('2027-01-15', 105493);
    const nota = account([title(1, '1054.93', { barcode: code, dueOn: '2027-01-10' })]);
    const links = [{ barcode: code, obligationId: nota.id, label: 'Nota 4521', boleto: false }];
    const p = plan({ rows: [row(code, proven)], obligations: [nota], links });
    expect(p.groups[0]).toMatchObject({ identification: 'linked_code', state: 'confirm' });
    expect(codes(p.groups[0]!.issues, 'confirm')).toEqual(['due_differs']);
    const seen = plan({ rows: [row(code, { ...proven, acknowledged: ['due_differs'] })], obligations: [nota], links });
    expect(seen.groups[0]!.state).toBe('ready');
  });

  it('a situação da compra resume as parcelas que valem', () => {
    const of = (...titles: [BoletoPlanTitle['status'], bigint?][]) =>
      obligationStatus(titles.map(([status, settled = 0n]) => ({ status, settled })));
    expect(of(['open'], ['cancelled'])).toBe('open');
    expect(of(['cancelled'])).toBe('cancelled');
    expect(of(['approved'], ['approved'])).toBe('approved');
    expect(of(['approved'], ['open'])).toBe('open');
    expect(of(['to_review'], ['open'])).toBe('to_review');
    expect(of(['settled', 100n], ['settled', 100n], ['cancelled'])).toBe('settled');
    expect(of(['settled', 100n], ['open'])).toBe('partially_settled');
    expect(of(['partially_settled', 30n])).toBe('partially_settled');
  });

  it('a soma da tela sai das mesmas linhas que ela mostra: o que falta não entra e o repetido conta uma vez', () => {
    const first = barcode('2027-01-15', 105493, 1);
    const p = plan({
      rows: [
        row(first, {}, { pages: [1] }),
        row(first, {}, { pages: [2] }),
        row(barcode(null, 0, 2), {}, { pages: [3] }),
      ],
    });
    const seen = describeBoletoPlan(p, () => {
      throw new Error('sem conta');
    }, [{ pages: 3, pagesRead: 2 }]);
    expect(seen.totals).toEqual({
      codes: 2,
      pages: 3,
      pagesRead: 2,
      ready: 0,
      identified: '1054.93',
      missingAmount: 1,
      missingDue: 1,
    });
    expect(seen.rows.map((r) => [r.effectiveAmount, r.effectiveDueOn, r.pages])).toEqual([
      ['1054.93', '2027-01-15', [1]],
      ['1054.93', '2027-01-15', [2]],
      [null, null, [3]],
    ]);
    expect(codes(seen.rows[1]!.issues)).toContain('code_repeated');
  });

  it('teste 01: três boletos na conta sem vencimento viram três parcelas da mesma compra', () => {
    const rows = THREE.map((b, i) => row(barcode(b.dueOn, b.cents, i + 1), proven));
    const [group, ...others] = plan({ rows, obligations: [account([title(1, '3164.80')])] }).groups;
    expect(others).toEqual([]);
    expect(group).toMatchObject({
      identification: 'supplier_number',
      state: 'ready',
      mode: 'schedule',
      openBefore: 316480n,
      newAmount: 316480n,
      withoutBoleto: 0n,
      difference: 0n,
      approval: 'pending',
      losesApproval: false,
    });
    expect(group!.parcels.map((p) => [p.titleId, p.number, p.dueOn, p.amount, p.state])).toEqual([
      [uid(1), 1, '2027-01-15', '1054.93', 'new_boleto'],
      [null, 2, '2027-02-15', '1054.93', 'new_boleto'],
      [null, 3, '2027-03-15', '1054.94', 'new_boleto'],
    ]);
  });

  it('teste 03: só o mesmo valor ou o mesmo nome sugere, nunca vincula', () => {
    const rows = THREE.map((b, i) => row(barcode(b.dueOn, b.cents, i + 1), { beneficiaryName: 'Fornecedor Exemplo' }));
    const same = [account([title(1, '3164.80')]), account([title(2, '3164.80')], { documentNumber: '9000' })];
    const result = plan({ rows, obligations: same });
    expect(result.groups).toEqual([]);
    expect(result.unassigned).toHaveLength(1);
    expect(result.unassigned[0]!.candidates.map((c) => [c.obligation.id, c.reasons])).toEqual([
      [uid(1), ['sum_is_balance', 'no_due_date']],
      [uid(2), ['sum_is_balance', 'no_due_date']],
    ]);
  });

  it('teste 03: com duas contas iguais, série diferente ou outra unidade, a prova documental não decide', () => {
    const rows = [row(barcode('2027-01-15', 316480), proven, { series: '2' })];
    const one = account([title(1, '3164.80')]);
    expect(plan({ rows, obligations: [one] }).groups).toEqual([]);
    const plain = [row(barcode('2027-01-15', 316480), proven)];
    expect(plan({ rows: plain, obligations: [one, account([title(2, '3164.80')])] }).groups).toEqual([]);
    expect(plan({ rows: plain, obligations: [{ ...one, unitId: uid(9) }] }).groups).toEqual([]);
    expect(plan({ rows: plain, obligations: [one] }).groups[0]!.state).toBe('ready');
  });

  it('a chave da NF-e no arquivo prova a conta mesmo sem número no boleto', () => {
    const key = '27261211444777000161550010000045211000045215';
    const result = plan({
      rows: [row(barcode('2027-01-15', 316480), {}, { nfeKey: key })],
      obligations: [account([title(1, '3164.80')], { nfeKey: key })],
    });
    expect(result.groups[0]).toMatchObject({ identification: 'nfe_key', mode: 'attach', state: 'ready' });
  });

  it('teste 04: sem valor ou vencimento o boleto espera; o preenchimento à mão completa', () => {
    const noValue = barcode('2027-01-15', 0);
    const target = { targetId: uid(1) };
    const waiting = plan({ rows: [row(noValue)], obligations: [account([title(1, '500.00')])], ...target });
    expect(waiting.groups[0]!.state).toBe('blocked');
    expect(codes(waiting.rows[0]!.issues, 'block')).toEqual(['amount_missing']);
    const filled = plan({
      rows: [row(noValue, { amount: '500.00' })],
      obligations: [account([title(1, '500.00')])],
      ...target,
    });
    expect(filled.groups[0]).toMatchObject({ state: 'ready', mode: 'attach' });

    const invalid = plan({
      rows: [row(`${barcode('2027-01-15', 50000).slice(0, 43)}0`)],
      obligations: [account([title(1, '500.00')])],
      ...target,
    });
    expect(codes(invalid.rows[0]!.issues, 'block')).toContain('code_invalid');
    const manual = row('', { source: 'manual', amount: '500.00', dueOn: '2027-01-15' });
    expect(plan({ rows: [manual], obligations: [account([title(1, '500.00')])], ...target }).groups[0]!.state).toBe(
      'confirm',
    );
    const confirmed = { ...manual, acknowledged: ['code_missing' as const] };
    expect(plan({ rows: [confirmed], obligations: [account([title(1, '500.00')])], ...target }).groups[0]!.state).toBe(
      'ready',
    );
  });

  it('teste 05: parcelas já criadas só recebem o boleto; valores iguais seguem o vencimento e a parcela impressa', () => {
    const titles = [
      title(1, '500.00', { number: 1, dueOn: '2027-01-15' }),
      title(2, '500.00', { number: 2, dueOn: '2027-02-15' }),
      title(3, '500.00', { number: 3 }),
    ];
    const rows = [
      row(barcode('2027-03-15', 50000, 3), { parcelLabel: '3/3' }),
      row(barcode('2027-02-15', 50000, 2)),
      row(barcode('2027-01-15', 50000, 1)),
    ];
    const [group] = plan({ rows, obligations: [account(titles)], targetId: uid(1) }).groups;
    expect(group).toMatchObject({ mode: 'attach', state: 'ready', newAmount: 150000n, difference: 0n });
    expect(group!.steps.map((s) => [s.rowId, s.titleId]).sort()).toEqual(
      [
        [rows[0]!.id, uid(3)],
        [rows[1]!.id, uid(2)],
        [rows[2]!.id, uid(1)],
      ].sort(),
    );
    const later = plan({
      rows: [row(barcode('2027-01-20', 50000, 1))],
      obligations: [account([titles[0]!])],
      targetId: uid(1),
    });
    expect(codes(later.groups[0]!.issues, 'confirm')).toEqual(['due_differs']);
  });

  it('teste 05: dois de três boletos deixam o resto numa parcela só, que a pessoa confirma', () => {
    const rows = THREE.slice(0, 2).map((b, i) => row(barcode(b.dueOn, b.cents, i + 1), proven));
    const obligations = [account([title(1, '3164.80')])];
    const [first] = plan({ rows, obligations }).groups;
    expect(first).toMatchObject({ state: 'confirm', withoutBoleto: 105494n, difference: 105494n });
    expect(first!.parcels.map((p) => [p.dueOn, p.amount, p.state])).toEqual([
      ['2027-01-15', '1054.93', 'new_boleto'],
      ['2027-02-15', '1054.93', 'new_boleto'],
      [null, '1054.94', 'without_boleto'],
    ]);
    const accept = (confirmedRemainder: string) =>
      plan({ rows, obligations, targetsInput: [{ targetId: uid(1), confirmedRemainder }] }).groups[0]!.state;
    expect(accept('1054.94')).toBe('ready');
    // O aceite vale para o saldo que a pessoa viu.
    expect(accept('1000.00')).toBe('confirm');
    // Falta o valor de um boleto: a sobra ainda vai mudar, e não se pede para confirmar.
    const unread = plan({
      rows: [...rows, row(barcode('2027-03-15', 0, 3), proven)],
      obligations,
      targetId: uid(1),
    }).groups[0]!;
    expect(unread.state).toBe('blocked');
    expect(codes(unread.issues, 'confirm')).toEqual([]);

    const linked = account([
      title(1, '1054.93', { dueOn: '2027-01-15', boleto: true, barcode: barcode('2027-01-15', 105493, 1) }),
      title(2, '1054.93', { number: 2, dueOn: '2027-02-15', boleto: true, barcode: barcode('2027-02-15', 105493, 2) }),
      title(3, '1054.94', { number: 3 }),
    ]);
    const [last] = plan({ rows: [row(barcode('2027-03-15', 105494, 3), proven)], obligations: [linked] }).groups;
    expect(last).toMatchObject({ mode: 'attach', state: 'ready', alreadyLinked: 210986n, withoutBoleto: 0n });
  });

  it('teste 06: a conta paga em parte fecha no valor pago e só o saldo se divide', () => {
    const paid = title(1, '1000.00', { settled: 30000n, status: 'partially_settled', approvalRequired: false });
    const rows = [row(barcode('2027-01-15', 35000, 1)), row(barcode('2027-02-15', 35000, 2))];
    const [group] = plan({ rows, obligations: [account([paid])], targetId: uid(1) }).groups;
    expect(group).toMatchObject({ state: 'ready', openBefore: 70000n, closed: [uid(1)], approval: 'pending' });
    expect(group!.parcels.map((p) => [p.titleId, p.amount, p.openAmount, p.state])).toEqual([
      [uid(1), '300.00', '0.00', 'paid'],
      [null, '350.00', '350.00', 'new_boleto'],
      [null, '350.00', '350.00', 'new_boleto'],
    ]);
  });

  it('teste 07: o boleto repetido conta uma vez; o de outra conta avisa e não muda de lugar', () => {
    const code = barcode('2027-01-15', 50000);
    const repeated = plan({
      rows: [row(code), row(code)],
      obligations: [account([title(1, '1000.00')])],
      targetId: uid(1),
    });
    expect(repeated.groups[0]!.rows).toHaveLength(1);
    expect(codes(repeated.rows[1]!.issues, 'block')).toEqual(['code_repeated']);
    const link = { barcode: code, obligationId: uid(2), label: 'NF 9000', boleto: true };
    const obligations = [account([title(1, '500.00')]), account([title(2, '500.00')], { documentNumber: '9000' })];
    const elsewhere = plan({ rows: [row(code)], obligations, targetId: uid(1), links: [link] });
    expect(elsewhere.groups).toEqual([]);
    expect(elsewhere.rows[0]!.issues.map((i) => [i.code, i.detail])).toContainEqual(['linked_elsewhere', 'NF 9000']);
    const done = plan({ rows: [row(code)], obligations, links: [link] });
    expect(done.rows[0]!.state).toBe('linked');
    expect(done.groups).toEqual([]);
    const hidden = plan({ rows: [row(code)], obligations, links: [{ ...link, obligationId: null, label: 'Outra' }] });
    expect(codes(hidden.rows[0]!.issues, 'block')).toEqual(['linked_elsewhere']);
  });

  it('teste 08: um centavo de diferença não se ajusta sozinho', () => {
    const obligations = [account([title(1, '500.00')])];
    const over = plan({ rows: [row(barcode('2027-01-15', 50001))], obligations, targetId: uid(1) }).groups[0]!;
    expect(over).toMatchObject({ state: 'blocked', difference: -1n });
    expect(codes(over.issues, 'block')).toEqual(['exceeds_balance']);
    const under = plan({ rows: [row(barcode('2027-01-15', 49999))], obligations, targetId: uid(1) }).groups[0]!;
    expect(under).toMatchObject({ state: 'confirm', withoutBoleto: 1n });
    const charged = row(barcode('2027-01-15', 51000), { interest: '7.00', fine: '3.00' });
    expect(codes(plan({ rows: [charged], obligations, targetId: uid(1) }).rows[0]!.issues, 'block')).toEqual([
      'adjustment_reason',
    ]);
    const explained = { ...charged, differenceReason: 'Boleto atualizado pelo banco' };
    expect(plan({ rows: [explained], obligations, targetId: uid(1) }).groups[0]).toMatchObject({
      state: 'ready',
      mode: 'attach',
      newAmount: 50000n,
    });
  });

  it('teste 08: outro pagador bloqueia; outro beneficiário e outro número pedem motivo e nova aprovação', () => {
    const approved = [account([title(1, '500.00', { status: 'approved', approvalRequired: false })])];
    const code = barcode('2027-01-15', 50000);
    const kept = plan({ rows: [row(code, proven)], obligations: approved }).groups[0]!;
    expect(kept).toMatchObject({ approval: 'kept', losesApproval: false, state: 'ready' });

    const payer = plan({ rows: [row(code, { payerCnpj: OTHER_CLINIC })], obligations: approved, targetId: uid(1) });
    expect(payer.groups[0]!.state).toBe('blocked');

    const ceded = row(code, { beneficiaryCnpj: OTHER_SUPPLIER, documentRef: '777' });
    const asked = plan({ rows: [ceded], obligations: approved, targetId: uid(1) }).groups[0]!;
    expect(codes(asked.issues, 'confirm')).toEqual(['beneficiary_differs', 'reference_differs']);
    const accepted = { ...ceded, acknowledged: ['beneficiary_differs' as const, 'reference_differs' as const] };
    const without = plan({ rows: [accepted], obligations: approved, targetId: uid(1) }).groups[0]!;
    expect(without.state).toBe('confirm');
    const targetsInput = [{ targetId: uid(1), reason: 'Cobrança cedida ao banco' }];
    expect(plan({ rows: [accepted], obligations: approved, targetId: uid(1), targetsInput }).groups[0]).toMatchObject({
      state: 'ready',
      approval: 'pending',
      losesApproval: true,
    });
  });

  it('teste 08: duas datas pedem escolha; conta paga ou cancelada não recebe boleto', () => {
    const obligations = [account([title(1, '500.00')])];
    const conflict = row(barcode('2027-01-15', 50000), {}, { printedDueOn: '2027-01-20' });
    const asked = plan({ rows: [conflict], obligations, targetId: uid(1) }).rows[0]!;
    expect(asked.issues).toMatchObject([
      { code: 'due_conflict', level: 'confirm', detail: 'Impresso: 20/01/2027 · Código: 15/01/2027' },
    ]);
    const chosen = { ...conflict, dueOn: '2027-01-20', dueConfirmed: true };
    const done = plan({ rows: [chosen], obligations, targetId: uid(1) });
    expect(done.groups[0]).toMatchObject({ state: 'ready' });
    expect(done.groups[0]!.steps[0]!.dueOn).toBe('2027-01-20');

    const settled = account([title(1, '500.00', { settled: 50000n, status: 'settled' })]);
    const cancelled = account([title(1, '500.00', { status: 'cancelled' })]);
    for (const [o, code] of [
      [settled, 'target_settled'],
      [cancelled, 'target_cancelled'],
    ] as const) {
      const result = plan({ rows: [row(barcode('2027-01-15', 50000), proven)], obligations: [o] });
      // Aparece para consulta, sem receber o boleto.
      expect(result.groups).toEqual([]);
      expect(result.unassigned[0]!.candidates[0]).toMatchObject({ selectable: false });
      const forced = plan({ rows: [row(barcode('2027-01-15', 50000))], obligations: [o], targetId: uid(1) });
      expect(codes(forced.groups[0]!.issues, 'block')).toEqual([code]);
    }
  });

  it('teste 09: o arquivo com boletos de duas notas se separa, e o sem prova fica pendente', () => {
    const obligations = [account([title(1, '1000.00')]), account([title(2, '500.00')], { documentNumber: '9000' })];
    const rows = [
      row(barcode('2027-01-15', 50000, 1), proven),
      row(barcode('2027-02-15', 50000, 2), proven),
      row(barcode('2027-01-15', 50000, 3), { ...proven, documentRef: '9000' }),
      row(barcode('2027-01-15', 12345, 4), { beneficiaryName: 'Sem prova' }),
    ];
    const result = plan({ rows, obligations });
    expect(result.groups.map((g) => [g.obligation.id, g.rows.length, g.state])).toEqual([
      [uid(1), 2, 'ready'],
      [uid(2), 1, 'ready'],
    ]);
    expect(result.unassigned).toEqual([{ rowIds: [rows[3]!.id], candidates: [] }]);
    const all = [...result.groups.flatMap((g) => g.rows.map((r) => r.row.id)), ...result.unassigned[0]!.rowIds];
    expect(new Set(all).size).toBe(4);
    // Um boleto maior que o saldo não se vincula só pelo número.
    const large = plan({ rows: [row(barcode('2027-01-15', 150000), proven)], obligations });
    expect(large.groups).toEqual([]);
    expect(large.unassigned[0]!.candidates[0]!.reasons).toContain('same_document_number');
  });

  it('retenção prevista: o boleto pelo líquido completa a conta, e ela não se divide', () => {
    const withheld = account([title(1, '1000.00', { withheld: 4650n })]);
    const net = plan({ rows: [row(barcode('2027-01-15', 95350))], obligations: [withheld], targetId: uid(1) })
      .groups[0]!;
    expect(net).toMatchObject({ state: 'ready', mode: 'attach', newAmount: 100000n, difference: 0n });
    const split = plan({ rows: [row(barcode('2027-01-15', 50000))], obligations: [withheld], targetId: uid(1) });
    expect(codes(split.groups[0]!.issues, 'block')).toEqual(['withholdings_split']);
    const recurring = account([title(1, '1000.00')], { recurring: true });
    const locked = plan({ rows: [row(barcode('2027-01-15', 50000))], obligations: [recurring], targetId: uid(1) });
    expect(codes(locked.groups[0]!.issues, 'block')).toEqual(['target_locked']);
  });

  it('parcelas com data só se refazem quando a soma é a mesma e a pessoa confirma', () => {
    const titles = [
      title(1, '600.00', { dueOn: '2027-01-10' }),
      title(2, '400.00', { number: 2, dueOn: '2027-02-10' }),
    ];
    const rows = [row(barcode('2027-01-15', 50000, 1)), row(barcode('2027-02-15', 50000, 2))];
    const group = plan({ rows, obligations: [account(titles)], targetId: uid(1) }).groups[0]!;
    expect(codes(group.issues, 'confirm')).toEqual(['parcels_reorganized']);
    const partial = plan({ rows: rows.slice(0, 1), obligations: [account(titles)], targetId: uid(1) }).groups[0]!;
    expect(codes(partial.issues, 'block')).toEqual(['parcels_mismatch']);
    const one = plan({ rows: [row(barcode('2027-01-15', 100000))], obligations: [account(titles)], targetId: uid(1) });
    expect(one.groups[0]!.removed).toEqual([uid(2)]);
    expect(one.groups[0]!.parcels).toHaveLength(1);
  });

  it('a soma das parcelas é sempre o saldo, e a assinatura muda quando a conta muda', () => {
    for (let total = 1; total <= 40; total++) {
      for (let n = 1; n <= 4; n++) {
        const part = Math.floor((total * 100 + 7) / (n + (total % 3)));
        const rows = Array.from({ length: n }, (_, i) => row(barcode('2027-01-15', part, i + 1)));
        const settled = total % 4 === 0 ? 500n : 0n;
        const o = account([title(1, String(total * 100), { settled, status: settled ? 'partially_settled' : 'open' })]);
        const g = plan({ rows, obligations: [o], targetId: uid(1) }).groups[0]!;
        const after = g.parcels.reduce((sum, p) => sum + moneyToCents(p.openAmount), 0n);
        if (g.state !== 'blocked') expect(after).toBe(g.openBefore);
      }
    }
    const rows = [row(barcode('2027-01-15', 50000))];
    const signature = (version: number) =>
      plan({ rows, obligations: [account([title(1, '500.00', { version })])], targetId: uid(1) }).signature;
    expect(signature(1)).toBe(signature(1));
    expect(signature(1)).not.toBe(signature(2));
  });
});
