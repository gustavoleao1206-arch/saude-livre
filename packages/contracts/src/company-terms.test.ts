import { describe, expect, it } from 'vitest';
import {
  addDays,
  CompanyContractCreateRequestSchema,
  contractAlert,
  type ContractDeadlineInput,
  contractDeadlines,
  contractPriceFor,
  ContractPriceItemsInputSchema,
  contractValidity,
  contractValidityLabel,
  ContractTermsInputSchema,
  DEFAULT_CONTRACT_TERMS,
  ContractTermsSchema,
  priceTableOn,
  SaleCreateRequestSchema,
} from './index.js';

const uuid = (n: number) => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const VACCINE = uuid(1);
const PACKAGE = uuid(2);
const [SERRARIA, PONTA_VERDE] = [uuid(11), uuid(12)];

/** Vigência de 2027, renovada só por aditivo com nova tabela, 30 dias corridos antes do fim. */
const contract: ContractDeadlineInput = {
  status: 'active',
  startsOn: '2027-01-01',
  endsOn: '2027-12-31',
  renewal: 'amendment',
  renewalNoticeDays: 30,
  renewalNeedsPriceTable: true,
  nextAdjustmentOn: null,
};

describe('vigência do contrato', () => {
  const c = { status: 'active', startsOn: '2027-01-01', endsOn: '2027-12-31' };
  it.each([
    ['2026-12-31', 'starts_later', 'Começa em 01/01/2027'],
    ['2027-01-01', 'in_force', 'Vale hoje, até 31/12/2027'],
    ['2027-12-31', 'in_force', 'Vale hoje, até 31/12/2027'],
    ['2028-01-01', 'expired', 'Terminou em 31/12/2027'],
  ])('em %s: %s', (day, validity, label) => {
    expect(contractValidity(c, day)).toBe(validity);
    expect(contractValidityLabel({ ...c, validity: contractValidity(c, day) })).toBe(label);
  });
  it('só o contrato ativo tem validade; sem fim, vale sem data', () => {
    for (const status of ['draft', 'ended', 'cancelled'])
      expect(contractValidity({ ...c, status }, '2027-06-01')).toBe('none');
    expect(contractValidityLabel({ ...c, validity: 'none' })).toBeNull();
    expect(contractValidityLabel({ ...c, endsOn: null, validity: 'in_force' })).toBe('Vale hoje, sem data de fim');
  });
});

describe('prazos e avisos', () => {
  const kinds = (c: ContractDeadlineInput, today: string) =>
    contractDeadlines(c, today).map((d) => [d.kind, d.on, d.alertOn, d.state]);

  it('30 dias corridos antes de 31/12/2027 é 01/12/2027, sem renovar sozinho', () => {
    expect(kinds(contract, '2027-06-01')).toEqual([
      ['starts', '2027-01-01', null, 'done'],
      ['renewal', '2027-12-01', '2027-12-01', 'upcoming'],
      ['ends', '2027-12-31', '2027-12-01', 'upcoming'],
    ]);
    expect(contractAlert(contract, '2027-11-30')).toBeNull();
    expect(contractAlert(contract, '2027-12-01')).toEqual({
      kind: 'renewal',
      at: '2027-12-01',
      severity: 'warning',
      message: 'Para renovar, o aditivo e a nova tabela de preços até 01/12/2027. O contrato termina em 31/12/2027',
    });
    // Passou do prazo e do fim: continua avisando, e o contrato continua terminado.
    expect(contractAlert(contract, '2027-12-20')).toMatchObject({ kind: 'renewal', at: '2027-12-01' });
    expect(contractAlert(contract, '2028-01-01')).toMatchObject({ kind: 'ends', severity: 'critical' });
    expect(contractValidity({ ...contract }, '2028-01-01')).toBe('expired');
  });
  it('a renovação automática do texto só vira aviso de quem não quer renovar', () => {
    const auto = { ...contract, renewal: 'automatic' as const, renewalNoticeDays: 60 };
    expect(contractAlert(auto, '2027-11-01')).toMatchObject({
      kind: 'renewal',
      message: 'O texto prevê renovação automática. Quem não quiser renovar avisa até 01/11/2027',
    });
    expect(kinds({ ...auto, renewalNoticeDays: null }, '2027-06-01').map(([k]) => k)).toEqual(['starts', 'ends']);
  });
  it('sem renovação prevista, o fim avisa 30 dias antes; o reajuste também', () => {
    const plain = { ...contract, renewal: null, renewalNoticeDays: null, nextAdjustmentOn: '2027-07-01' };
    expect(contractAlert(plain, '2027-05-31')).toBeNull();
    expect(contractAlert(plain, '2027-06-01')).toMatchObject({
      kind: 'adjustment',
      message: 'Reajuste previsto para 01/07/2027',
    });
    expect(contractAlert(plain, '2027-07-03')?.message).toContain('(2 dia(s) atrás) ainda não foi registrado');
    // O fim da vigência é mais urgente que o reajuste esquecido.
    expect(contractAlert(plain, '2027-12-01')).toMatchObject({ kind: 'ends', severity: 'warning' });
  });
  it('rascunho mostra os prazos sem avisar; encerrado não tem prazo em aberto', () => {
    expect(contractAlert({ ...contract, status: 'draft' }, '2027-12-10')).toBeNull();
    expect(contractAlert({ ...contract, status: 'ended' }, '2027-12-10')).toBeNull();
    expect(new Set(contractDeadlines({ ...contract, status: 'ended' }, '2027-06-01').map((d) => d.state))).toEqual(
      new Set(['done']),
    );
  });
  it('contrato sem data de fim não inventa vencimento', () => {
    expect(kinds({ ...contract, endsOn: null }, '2030-01-01').map(([k]) => k)).toEqual(['starts']);
  });
});

describe('tabelas de preço', () => {
  const table = (sequence: number, validFrom: string, validTo: string | null = null, status = 'approved' as const) => ({
    sequence,
    validFrom,
    validTo,
    status,
  });
  it('vale a aprovada mais nova que já começou', () => {
    const tables = [
      table(1, '2027-01-01'),
      table(2, '2027-07-01'),
      { ...table(3, '2027-08-01'), status: 'draft' as const },
    ];
    expect(priceTableOn(tables, '2026-12-31')).toBeNull();
    expect(priceTableOn(tables, '2027-06-30')?.sequence).toBe(1);
    expect(priceTableOn(tables, '2027-07-01')?.sequence).toBe(2);
    expect(priceTableOn(tables, '2027-09-01')?.sequence).toBe(2);
  });
  it('a tabela temporária devolve a vez à anterior; se nenhuma vale, não há preço', () => {
    const tables = [table(1, '2027-01-01'), table(2, '2027-03-01', '2027-03-31')];
    expect(priceTableOn(tables, '2027-03-31')?.sequence).toBe(2);
    expect(priceTableOn(tables, '2027-04-01')?.sequence).toBe(1);
    expect(priceTableOn([table(1, '2027-01-01', '2027-02-28')], '2027-04-01')).toBeNull();
  });
  it('duas tabelas do mesmo dia: vale a última versão', () => {
    expect(priceTableOn([table(1, '2027-01-01'), table(2, '2027-01-01')], '2027-01-01')?.sequence).toBe(2);
  });
  it('o preço da unidade vale mais que o de todas, e dose avulsa não é pacote', () => {
    const items = [
      { itemKind: 'vaccine', itemId: VACCINE, unitId: null, price: '250.00' },
      { itemKind: 'vaccine', itemId: VACCINE, unitId: PONTA_VERDE, price: '260.00' },
      { itemKind: 'package', itemId: PACKAGE, unitId: null, price: '690.00' },
    ];
    const price = (itemKind: string, itemId: string, unit: string) =>
      contractPriceFor(items, { itemKind, itemId }, unit)?.price;
    expect(price('vaccine', VACCINE, SERRARIA)).toBe('250.00');
    expect(price('vaccine', VACCINE, PONTA_VERDE)).toBe('260.00');
    expect(price('package', PACKAGE, SERRARIA)).toBe('690.00');
    expect(price('package', VACCINE, SERRARIA)).toBeUndefined();
  });
});

describe('entrada da tabela e das condições', () => {
  const item = { itemKind: 'vaccine', itemId: VACCINE, price: '250.00' };
  const issues = (value: unknown) =>
    ContractPriceItemsInputSchema.safeParse(value).error?.issues.map((i) => [i.path.join('.'), i.message]) ?? [];
  it('completa o que falta e recusa item repetido na mesma unidade', () => {
    expect(ContractPriceItemsInputSchema.parse([item])).toEqual([
      {
        ...item,
        unitId: null,
        quantity: 1,
        listPrice: null,
        discountPercent: null,
        paymentMethod: null,
        description: null,
      },
    ]);
    expect(issues([item, { ...item, unitId: SERRARIA }])).toEqual([]);
    expect(issues([item, item])).toEqual([['', 'Cada item entra uma vez por unidade']]);
  });
  it('quantidade é só do pacote; preço zero e preço cheio menor são recusados', () => {
    expect(issues([{ ...item, itemKind: 'package', itemId: PACKAGE, quantity: 3 }])).toEqual([]);
    expect(issues([{ ...item, quantity: 3 }])).toEqual([['0.quantity', 'A quantidade é só do pacote']]);
    expect(issues([{ ...item, price: '0.00' }])).toEqual([['0.price', 'O preço precisa ser maior que zero']]);
    expect(issues([{ ...item, listPrice: '200.00' }])).toEqual([
      ['0.listPrice', 'O preço cheio é menor que o cobrado'],
    ]);
  });
  it('condições: o que não veio fica ausente, e o texto vazio vira nulo', () => {
    expect(ContractTermsInputSchema.parse({ eligibility: '  ', externalNumber: ' 045/2026 ' })).toEqual({
      eligibility: null,
      externalNumber: '045/2026',
    });
    expect(ContractTermsInputSchema.safeParse({ renewalNoticeDays: 366 }).success).toBe(false);
    expect(ContractTermsSchema.parse(DEFAULT_CONTRACT_TERMS)).toMatchObject({ payer: 'company', indefinite: false });
  });
  it('o contrato aceita uma lista de preços só', () => {
    const base = {
      companyId: uuid(20),
      unitId: SERRARIA,
      startsOn: '2027-01-01',
      endsOn: '2027-12-31',
      paymentTermDays: 0,
    };
    expect(CompanyContractCreateRequestSchema.safeParse({ ...base, priceItems: [item] }).success).toBe(true);
    const both = CompanyContractCreateRequestSchema.safeParse({ ...base, prices: [item], priceItems: [item] });
    expect(both.error?.issues.map((i) => i.path.join('.'))).toEqual(['priceItems']);
    // Os limites do cadastro continuam: quem lê o PDF mostra o valor escrito e pede a decisão.
    expect(CompanyContractCreateRequestSchema.safeParse({ ...base, paymentTermDays: 181 }).success).toBe(false);
    expect(CompanyContractCreateRequestSchema.safeParse({ ...base, installments: 13 }).success).toBe(false);
  });
});

describe('convênio na venda', () => {
  const sale = {
    unitId: SERRARIA,
    customerKind: 'person',
    payerPersonId: uuid(30),
    items: [{ itemKind: 'vaccine', itemId: VACCINE, quantity: 1, beneficiaryPersonId: uuid(30), intent: 'immediate' }],
  };
  const agreement = { contractId: uuid(40), eligibilityConfirmed: true };
  const paths = (value: unknown) =>
    SaleCreateRequestSchema.safeParse(value).error?.issues.map((i) => i.path.join('.')) ?? [];
  it('pede a confirmação do direito e é só da venda à pessoa', () => {
    expect(paths({ ...sale, agreement })).not.toContain('agreement');
    expect(paths({ ...sale, agreement: { ...agreement, eligibilityConfirmed: false } })).toContain(
      'agreement.eligibilityConfirmed',
    );
    expect(paths({ ...sale, customerKind: 'company', payerPersonId: null, contractId: uuid(41), agreement })).toContain(
      'agreement',
    );
  });
});

it('a soma de dias não escorrega na virada do mês', () => {
  expect(addDays('2027-12-31', -30)).toBe('2027-12-01');
  expect(addDays('2028-02-29', 1)).toBe('2028-03-01');
});
