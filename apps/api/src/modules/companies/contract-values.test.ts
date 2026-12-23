import { describe, expect, it } from 'vitest';
import { type ContractState, valuesAtIssue } from './contract-state.js';
import { amendedUnits, amendmentDateProblem, type AppliedAmendment, valuesOn } from './contract-values.js';

const amendment = (
  sequence: number,
  effectiveOn: string,
  key: 'lateFinePercent' | 'unitIds',
  before: string,
  after: string,
  status = 'approved',
): AppliedAmendment => ({
  sequence,
  status,
  effectiveOn,
  changes: { terms: [{ key, before, after }], prices: [], keptPrices: 0 },
});

describe('a ordem dos aditivos', () => {
  const amendments = [amendment(1, '2027-06-01', 'lateFinePercent', '2.00', '3.00')];
  const tables = [
    { status: 'approved', validFrom: '2027-01-01' },
    { status: 'approved', validFrom: '2027-08-01' },
    { status: 'draft', validFrom: '2028-01-01' },
  ];
  const problem = (effectiveOn: string, tableFrom: string | null = null) =>
    amendmentDateProblem({ effectiveOn, tableFrom }, '2027-01-01', amendments, tables);

  it('não começa antes do contrato, do último aditivo nem da última tabela aprovada', () => {
    expect(problem('2026-12-31')).toMatchObject({ key: 'effectiveOn' });
    expect(problem('2027-05-31')!.message).toContain('01/06/2027');
    expect(problem('2027-06-01')).toBeNull();
    expect(problem('2027-06-01', '2027-07-31')).toMatchObject({ key: 'tableValidFrom' });
    expect(problem('2027-06-01', '2027-07-31')!.message).toContain('01/08/2027');
    // No mesmo dia vale a mais nova.
    expect(problem('2027-06-01', '2027-08-01')).toBeNull();
  });

  it('o aditivo recusado ou pendente não segura a data', () => {
    const others = [
      amendment(1, '2027-06-01', 'lateFinePercent', '2.00', '3.00', 'rejected'),
      amendment(2, '2027-07-01', 'lateFinePercent', '2.00', '4.00', 'pending'),
    ];
    expect(amendmentDateProblem({ effectiveOn: '2027-02-01', tableFrom: null }, '2027-01-01', others, [])).toBeNull();
  });
});

describe('os termos no dia certo', () => {
  it('a unidade que o aditivo tirou sai na data dele', () => {
    const list = [amendment(1, '2027-06-01', 'unitIds', 'a,b', 'a')];
    expect(amendedUnits(list)).toBe('a');
    // A gravada ainda traz as duas: quem manda é o aditivo.
    expect(valuesOn({ unitIds: 'a,b' }, list, '2027-05-31').unitIds).toBe('a,b');
    expect(valuesOn({ unitIds: 'a,b' }, list, '2027-06-01').unitIds).toBe('a');
    expect(amendedUnits([amendment(1, '2027-06-01', 'unitIds', 'a,b', 'a', 'pending')])).toBeNull();
  });

  it('a conta já lançada não muda de multa com o aditivo retroativo aprovado depois', () => {
    const change = { ...amendment(1, '2027-02-01', 'lateFinePercent', '2.00', '5.00') };
    const state = {
      latest: { lateFinePercent: '5.00' },
      amendments: [{ ...change, approvedAt: new Date('2027-03-10T12:00:00Z') }],
    } as unknown as ContractState;
    const fine = (issuedOn: string, createdAt: string) =>
      valuesAtIssue(state, issuedOn, new Date(createdAt)).lateFinePercent;
    expect(fine('2027-03-01', '2027-03-01T12:00:00Z')).toBe('2.00');
    expect(fine('2027-03-15', '2027-03-15T12:00:00Z')).toBe('5.00');
    // Lançada depois, com emissão de antes da data do aditivo: valem os termos daquele dia.
    expect(fine('2027-01-20', '2027-03-15T12:00:00Z')).toBe('2.00');
  });
});
