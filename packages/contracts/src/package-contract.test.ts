import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  cancellationPendencies,
  currentParties,
  fillTermFields,
  isPackageTermModel,
  normalizePackageParties,
  oneClickParties,
  PACKAGE_TERM_MODEL_BODY,
  PACKAGE_TERM_MODEL_CLAUSES,
  PACKAGE_TERM_MODEL_TEXTS,
  packagePartySuggestions,
  PackageTermDraftRequestSchema,
  PackageTermUnitSettingsRequestSchema,
  type PartyPerson,
  type PartySuggestionSource,
  SaleItemRequestSchema,
  termContent,
  type TermFacts,
  termPendencies,
  termSigners,
  unknownTermFields,
} from './index.js';

const ID = (n: number) => `01a00000-0000-7000-8000-${String(n).padStart(12, '0')}`;
type Link = PartySuggestionSource['guardians'][number];
const link = (n: number, over: Partial<Link> = {}): Link => ({
  relationship: 'mother',
  isLegal: true,
  isFinancial: false,
  legalEffective: true,
  endedAt: null,
  guardian: { id: ID(n), displayName: `Pessoa ${n}`, status: 'active', isMinor: false },
  ...over,
});
const child = (guardians: Link[]): PartySuggestionSource => ({
  id: ID(1),
  displayName: 'Criança Teste',
  birthDate: '2024-03-10',
  isMinor: true,
  guardians,
});

describe('quem contrata, representa e assume a dívida (ADR-0065)', () => {
  it('adulto sem curador: o próprio paciente contrata com um clique, sem representante', () => {
    const s = packagePartySuggestions({
      id: ID(1),
      displayName: 'Adulto Teste',
      birthDate: '1980-05-20',
      isMinor: false,
      guardians: [],
    });
    expect(s.representationRequired).toBe(false);
    expect(oneClickParties(s)).toEqual({
      contractorPersonId: ID(1),
      legalRepresentativePersonId: null,
      debtAssumedByPersonId: null,
    });
  });

  it('criança com uma pessoa nos dois papéis: um clique, uma identificação e nenhuma assunção de dívida', () => {
    const s = packagePartySuggestions(child([link(2, { isFinancial: true })]));
    expect(oneClickParties(s)).toEqual({
      contractorPersonId: ID(2),
      legalRepresentativePersonId: ID(2),
      debtAssumedByPersonId: null,
    });
    expect(s.financialGuardians.map((p) => p.personId)).toEqual([ID(2)]);
    expect(s.self).toBeNull();
  });

  it('o financeiro é só um nome oferecido: nunca vira dívida nem representação sozinho', () => {
    const grandfather = link(3, {
      relationship: 'grandparent',
      isLegal: false,
      isFinancial: true,
      legalEffective: false,
    });
    const s = packagePartySuggestions(child([link(2), grandfather]));
    expect(oneClickParties(s)!.debtAssumedByPersonId).toBeNull();
    expect(s.legalRepresentatives.map((p) => p.personId)).toEqual([ID(2)]);
    expect(oneClickParties(packagePartySuggestions(child([grandfather])))).toBeNull();
  });

  it('dois representantes ativos, um encerrado e um inativo: pede a escolha e ignora o encerrado', () => {
    const s = packagePartySuggestions(
      child([
        link(2),
        link(3, { relationship: 'father' }),
        link(4, { endedAt: '2026-01-02T10:00:00.000Z' }),
        link(5, { guardian: { id: ID(5), displayName: 'Pessoa 2', status: 'inactive', isMinor: false } }),
      ]),
    );
    expect(s.legalRepresentatives.map((p) => p.personId)).toEqual([ID(2), ID(3)]);
    expect(oneClickParties(s)).toBeNull();
  });

  it('adulto com curador: a representação é necessária e o próprio paciente não contrata sozinho', () => {
    const s = packagePartySuggestions({
      ...child([link(2, { relationship: 'curator' })]),
      isMinor: false,
    });
    expect(s).toMatchObject({ self: null, representationRequired: true });
  });

  it('sem a data de nascimento, ninguém é oferecido como adulto: a tela pede a data', () => {
    const s = packagePartySuggestions({ ...child([]), birthDate: null, isMinor: false });
    expect(s).toMatchObject({ self: null, birthDateMissing: true, representationRequired: false });
    expect(oneClickParties(s)).toBeNull();
  });

  it('a mesma pessoa contrata e assume a dívida: fica uma identificação só', () => {
    const base = { contractorPersonId: ID(2), legalRepresentativePersonId: null };
    expect(normalizePackageParties({ ...base, debtAssumedByPersonId: ID(2) }).debtAssumedByPersonId).toBeNull();
    expect(normalizePackageParties({ ...base, debtAssumedByPersonId: ID(3) }).debtAssumedByPersonId).toBe(ID(3));
  });

  it('as partes são só de pacote, e ausente é diferente de nulo', () => {
    const item = { itemKind: 'package' as const, itemId: ID(9), beneficiaryPersonId: ID(1), quantity: 1 };
    expect(SaleItemRequestSchema.parse(item).parties).toBeUndefined();
    expect(SaleItemRequestSchema.parse({ ...item, parties: null }).parties).toBeNull();
    const vaccine = { ...item, itemKind: 'vaccine' as const, intent: 'immediate' as const };
    expect(SaleItemRequestSchema.safeParse({ ...vaccine, parties: {} }).success).toBe(false);
  });
});

const partyPerson = (n: number, over: Partial<PartyPerson> = {}): PartyPerson => ({
  id: ID(n),
  documentName: `Pessoa ${n} Teste`,
  displayName: `Pessoa ${n}`,
  birthDate: '1980-05-20',
  isMinor: false,
  active: true,
  document: { open: `CPF ${n}`, masked: `CPF •${n}` },
  contact: { channel: 'whatsapp', value: `+55829${String(n).padStart(8, '0')}`, hint: `•••${n}` },
  ...over,
});
/** Um pacote de uma criança (1), contratado e representado pela mãe (2), pago e completo. */
const facts = (over: Partial<TermFacts> = {}): TermFacts => ({
  saleNumber: 10,
  saleStatus: 'confirmed',
  saleDate: '2026-12-22',
  unit: {
    name: 'Unidade Teste',
    corporateName: 'Clínica Teste Ltda',
    cnpj: '11222333000181',
    address: 'Rua de Exemplo, 100',
    phone: '8233334455',
    email: null,
  },
  clinic: { userId: ID(90), name: 'Equipe Teste', role: 'Administração', email: 'equipe@exemplo.test' },
  parties: { contractorPersonId: ID(2), legalRepresentativePersonId: ID(2), debtAssumedByPersonId: null },
  people: new Map(
    [1, 2, 3].map((n) => [ID(n), partyPerson(n, n === 1 ? { birthDate: '2024-03-10', isMinor: true } : {})]),
  ),
  beneficiaryPersonId: ID(1),
  payerPersonId: ID(2),
  legalLinks: new Map([[ID(2), 'mother']]),
  packageName: 'Pacote Teste',
  units: ['Unidade Teste'],
  usageMonths: 12,
  endsOn: '2027-12-22',
  lines: [{ vaccineName: 'Vacina de teste', doses: 2, unitCents: 5000n }],
  total: '100.00',
  cancelledDoses: 'none',
  saleTotal: '100.00',
  otherItems: false,
  openCents: 0n,
  payments: [{ method: 'credit_card', amount: '100.00', installments: 1, paidOn: '2026-12-22' }],
  term: { version: 1, body: PACKAGE_TERM_MODEL_BODY },
  ...over,
});
const codes = (f: TermFacts) => termPendencies(f).map((p) => p.code);

describe('a montagem do termo (ADR-0065)', () => {
  it('as parcelas somam o valor pago, com o centavo que sobra na primeira', () => {
    const pay = (amount: string, installments: number) =>
      termContent(facts({ payments: [{ method: 'credit_card', amount, installments, paidOn: '2026-12-22' }] }), false)
        .payments[0]!;
    expect(codes(facts())).toEqual([]);
    expect(pay('100.00', 3)).toMatchObject({ installmentAmount: '33.33', firstInstallmentAmount: '33.34' });
    expect(pay('90.00', 3)).toMatchObject({ installmentAmount: '30.00', firstInstallmentAmount: null });
    expect(pay('100.00', 1)).toMatchObject({ installmentAmount: '100.00', firstInstallmentAmount: null });
  });

  it('o cancelamento vira aviso: o total contratado não muda, e o termo enviado também avisa', () => {
    const some = facts({ cancelledDoses: 'some' });
    expect(termContent(some, false)).toMatchObject({ total: '100.00', lines: [{ doses: 2, subtotal: '100.00' }] });
    expect(codes(some)).toEqual(['package_doses_cancelled']);
    expect(cancellationPendencies(some).map((p) => p.code)).toEqual(['package_doses_cancelled']);
    expect(codes(facts({ cancelledDoses: 'all' }))).toContain('package_cancelled');
    expect(cancellationPendencies(facts())).toEqual([]);
  });

  it('o adulto com curador não contrata por si', () => {
    const people = new Map([1, 2].map((n) => [ID(n), partyPerson(n)]));
    const f = facts({
      people,
      legalLinks: new Map([[ID(2), 'curator']]),
      parties: { contractorPersonId: ID(1), legalRepresentativePersonId: ID(2), debtAssumedByPersonId: null },
    });
    expect(codes(f)).toEqual(['contractor_represented']);
    expect(codes({ ...f, parties: { ...f.parties, contractorPersonId: ID(2) } })).toEqual([]);
  });

  it('dois cadastros unificados são uma pessoa: sem segundo devedor nem segunda assinatura', () => {
    // O cadastro 3 virou duplicado do 2: a leitura do 3 devolve a pessoa 2.
    const people = new Map([...facts().people, [ID(3), partyPerson(2)]]);
    const chosen = { contractorPersonId: ID(2), legalRepresentativePersonId: ID(3), debtAssumedByPersonId: ID(3) };
    const parties = currentParties(chosen, people);
    expect(parties).toEqual({
      contractorPersonId: ID(2),
      legalRepresentativePersonId: ID(2),
      debtAssumedByPersonId: null,
    });
    expect(termSigners(facts({ people, parties })).map((s) => s.role)).toEqual(['contractor', 'clinic']);
  });
});

describe('o modelo oficial do termo (ADR-0065)', () => {
  it('tem as nove cláusulas, com a empresa como campo, e não muda de texto', () => {
    expect(PACKAGE_TERM_MODEL_CLAUSES.map((c) => c[0]!.slice(0, 2))).toEqual(
      Array.from({ length: 9 }, (_, i) => `${i + 1}.`),
    );
    expect(PACKAGE_TERM_MODEL_BODY.match(/\{\{razao_social\}\}/g)).toHaveLength(1);
    expect(PACKAGE_TERM_MODEL_BODY).not.toMatch(/Ltda|LTDA|CCA/);
    // Mudou o texto? Confira com o modelo do proprietário antes de trocar o resumo.
    const text = JSON.stringify([PACKAGE_TERM_MODEL_CLAUSES, PACKAGE_TERM_MODEL_TEXTS]);
    expect(createHash('sha256').update(text).digest('hex')).toBe(
      '855825f2b5d687fc05b667799abc656ab7b1ff03afb8176d6aad79c94b0a409f',
    );
  });

  it('é reconhecido com outros espaços e deixa de ser oficial com uma palavra trocada', () => {
    expect(isPackageTermModel(PACKAGE_TERM_MODEL_BODY.replace(/\n/g, '\n\n  '))).toBe(true);
    expect(isPackageTermModel(PACKAGE_TERM_MODEL_BODY.replace('sem multa', 'com multa'))).toBe(false);
  });

  it('entra como rascunho, e um campo desconhecido é recusado', () => {
    expect(PackageTermDraftRequestSchema.safeParse({ body: PACKAGE_TERM_MODEL_BODY }).success).toBe(true);
    const wrong = PackageTermDraftRequestSchema.safeParse({ body: `${'Texto do termo. '.repeat(3)}{{cns_paciente}}` });
    expect(wrong.error?.issues[0]?.message).toBe('Campo desconhecido no texto: {{cns_paciente}}');
    expect(unknownTermFields('{{ nome_contratante }} e {{CPF_CONTRATANTE}}')).toEqual([]);
  });

  it('preenche numa passada só: um nome com chaves não vira outro campo', () => {
    expect(
      fillTermFields('{{nome_contratante}} / {{ cpf_contratante }} / {{total}}', {
        nome_contratante: '{{cpf_contratante}}',
        cpf_contratante: '•••-01',
      }),
    ).toBe('{{cpf_contratante}} / •••-01 / ');
  });
});

describe('dados da unidade no termo', () => {
  it('representante e função andam juntos, e o telefone é conferido', () => {
    const base = {
      representativeUserId: null,
      representativeRole: null,
      contactPhone: null,
      contactEmail: null,
      version: 0,
    };
    expect(PackageTermUnitSettingsRequestSchema.safeParse(base).success).toBe(true);
    expect(PackageTermUnitSettingsRequestSchema.safeParse({ ...base, representativeUserId: ID(7) }).success).toBe(
      false,
    );
    expect(PackageTermUnitSettingsRequestSchema.safeParse({ ...base, contactPhone: '123' }).success).toBe(false);
  });
});
