import { CONSENT_CHANNELS, type ConsentPurpose } from '@sl/contracts';
import { describe, expect, it } from 'vitest';
import {
  ageFacts,
  authorizedChannels,
  canContact,
  consentStatuses,
  type ConsentFacts,
  isLegalEffective,
  isPlausibleMother,
  type LatestConsent,
  mergedChannels,
  type MotherCandidate,
  type MotherMatchChild,
  motherMatch,
  nameColumns,
  pendingIssuesOf,
  type PersonState,
  possibleDuplicateReason,
  roleFieldErrors,
  sharesNameWord,
  todayIn,
} from './patient-rules.js';

const TODAY = '2026-11-12';
const adult: PersonState = {
  isPatient: true,
  birthDate: '1990-05-01',
  sex: 'female',
  hasCpf: true,
  cpfPending: false,
  hasForeignDocument: false,
  phoneCount: 1,
};
const paths = (state: PersonState, changed: ReadonlySet<never> | null = null, isLegalGuardian = false) =>
  roleFieldErrors(state, { today: TODAY, isLegalGuardian, changed }).map((e) => e.path);

describe('regras do M02 (funções puras)', () => {
  it('"hoje" no fuso da unidade e idade', () => {
    // 02:30 UTC de 13/11 ainda é 12/11 em Maceió (UTC−3).
    expect(todayIn('America/Maceio', new Date('2026-11-13T02:30:00Z'))).toBe('2026-11-12');
    // Fernando de Noronha (UTC−2) já virou o dia.
    expect(todayIn('America/Noronha', new Date('2026-11-13T02:30:00Z'))).toBe('2026-11-13');
    expect(ageFacts('2008-11-12', TODAY)).toEqual({ age: 18, isMinor: false });
    expect(ageFacts('2008-11-13', TODAY)).toEqual({ age: 17, isMinor: true });
    expect(ageFacts(null, TODAY)).toEqual({ age: null, isMinor: false });
  });

  it('nome: chave normalizada, busca com o social e "nome parecido"', () => {
    expect(nameColumns({ fullName: "Conceição D'Ávila", socialName: 'Ceça', motherName: 'Rita Sá' })).toEqual({
      nameKey: 'conceicao davila',
      searchName: 'conceicao davila ceca',
      motherKey: 'rita sa',
    });
    expect(sharesNameWord('ana clara souza', 'ana luiza souza')).toBe(true);
    expect(sharesNameWord('ana de sa', 'eva de sa')).toBe(false);
  });

  it('provável duplicidade: mesmo nome e nascimento, ou mesma data + mesma mãe + nome parecido', () => {
    const probe = { nameKey: 'ana clara souza', birthDate: '2020-01-01', motherKey: 'rita souza' };
    expect(possibleDuplicateReason(probe, { ...probe })).toBe('name_and_birth_date');
    expect(possibleDuplicateReason(probe, { ...probe, nameKey: 'ana luiza souza' })).toBe('birth_date_and_mother');
    expect(possibleDuplicateReason(probe, { ...probe, nameKey: 'ana luiza souza', motherKey: 'outra' })).toBeNull();
    expect(possibleDuplicateReason(probe, { ...probe, birthDate: '2020-01-02' })).toBeNull();
    expect(possibleDuplicateReason({ ...probe, birthDate: null }, { ...probe, birthDate: null })).toBeNull();
  });

  it('campos por papel: na criação todos; na alteração só os campos mexidos', () => {
    expect(paths(adult)).toEqual([]);
    expect(paths({ ...adult, hasCpf: false })).toEqual(['cpf']);
    expect(paths({ ...adult, hasCpf: false, hasForeignDocument: true })).toEqual([]);
    expect(paths({ ...adult, phoneCount: 0 })).toEqual(['phones']);
    expect(paths({ ...adult, sex: null })).toEqual(['sex']);
    expect(paths({ ...adult, birthDate: null })).toEqual(['birthDate']);
    expect(paths({ ...adult, birthDate: '2026-11-13' })).toEqual(['birthDate']);
    expect(paths({ ...adult, hasCpf: false, cpfPending: true })).toEqual(['cpfPending']);
    const minor = { ...adult, birthDate: '2020-01-01', hasCpf: false, cpfPending: true, phoneCount: 0 };
    expect(paths(minor)).toEqual([]);
    // Pagador sem data: tratado como maior (telefone); responsável legal precisa da data.
    const payer = { ...adult, isPatient: false, birthDate: null, sex: null };
    expect(paths(payer)).toEqual([]);
    expect(paths(payer, null, true)).toEqual(['birthDate']);
    // Alteração de outro campo num cadastro antigo incompleto: não bloqueia (vira pendência).
    expect(
      roleFieldErrors(
        { ...adult, phoneCount: 0, sex: null },
        { today: TODAY, isLegalGuardian: false, changed: new Set(['notes']) },
      ),
    ).toEqual([]);
    expect(
      roleFieldErrors(
        { ...adult, phoneCount: 0 },
        { today: TODAY, isLegalGuardian: false, changed: new Set(['phones']) },
      ).map((e) => e.path),
    ).toEqual(['phones']);
  });

  it('pendências: "ainda sem CPF" vira "sem CPF" aos 18 anos; menor ativo sem responsável legal', () => {
    const base = { ...adult, active: true, hasEffectiveLegalGuardian: false };
    expect(pendingIssuesOf(base, TODAY)).toEqual([]);
    const minor = { ...base, birthDate: '2020-01-01', hasCpf: false, cpfPending: true, phoneCount: 0 };
    expect(pendingIssuesOf(minor, TODAY).map((p) => p.code)).toEqual(['cpf_pending_minor', 'legal_guardian_missing']);
    expect(pendingIssuesOf({ ...minor, hasEffectiveLegalGuardian: true }, TODAY).map((p) => p.code)).toEqual([
      'cpf_pending_minor',
    ]);
    const turned18 = { ...minor, birthDate: '2008-11-12', hasEffectiveLegalGuardian: true };
    expect(pendingIssuesOf(turned18, TODAY).map((p) => p.code)).toEqual(['cpf_missing', 'phone_missing']);
  });

  it('vínculo legal efetivo: parentesco compatível com a idade e responsável ativo', () => {
    expect(isLegalEffective({ relationship: 'mother', isLegal: true, guardianActive: true }, true)).toBe(true);
    expect(isLegalEffective({ relationship: 'mother', isLegal: true, guardianActive: true }, false)).toBe(false);
    expect(isLegalEffective({ relationship: 'curator', isLegal: true, guardianActive: true }, false)).toBe(true);
    expect(isLegalEffective({ relationship: 'curator', isLegal: true, guardianActive: true }, true)).toBe(false);
    expect(isLegalEffective({ relationship: 'mother', isLegal: true, guardianActive: false }, true)).toBe(false);
    expect(isLegalEffective({ relationship: 'mother', isLegal: false, guardianActive: true }, true)).toBe(false);
  });

  it('"pode contatar?" (ADR-0043): o cadastro autoriza; o registro com canais limita e o vazio tira', () => {
    const at = new Date('2026-11-01T10:00:00Z');
    const latest = new Map<ConsentPurpose, LatestConsent>([
      [
        'vaccination_reminders',
        { channels: ['whatsapp', 'email'], givenBy: 'guardian', givenByGuardianId: 'g1', recordedAt: at },
      ],
      ['promotions', { channels: [], givenBy: 'self', givenByGuardianId: null, recordedAt: at }],
    ]);
    const facts: ConsentFacts = {
      active: true,
      isMinor: true,
      effectiveLegalGuardianIds: new Set(['g1']),
      contact: { phone: true, whatsapp: true, email: false },
    };
    const status = consentStatuses(latest, facts);
    // 3 finalidades (0.12.0: lembretes e ofertas pelo histórico de vacinas) × 4 canais.
    expect(status).toHaveLength(12);
    const of = (s: typeof status, purpose: string, channel: string) =>
      s.find((x) => x.purpose === purpose && x.channel === channel)!;
    // O registro com canais, de quem ainda vale, limita os canais.
    expect(of(status, 'vaccination_reminders', 'whatsapp')).toMatchObject({ canContact: true, blockedBy: null });
    expect(of(status, 'vaccination_reminders', 'email')).toMatchObject({ canContact: false, blockedBy: 'no_contact' });
    expect(of(status, 'vaccination_reminders', 'sms')).toMatchObject({
      authorized: false,
      blockedBy: 'not_authorized',
    });
    // Pediu para não receber: nenhum canal.
    expect(of(status, 'promotions', 'whatsapp')).toMatchObject({ authorized: false, blockedBy: 'not_authorized' });
    // Sem registro: autorizado pelo cadastro em todos os canais com contato.
    expect(of(status, 'vaccine_history_offers', 'sms')).toMatchObject({
      since: null,
      authorized: true,
      canContact: true,
    });
    expect(of(status, 'vaccine_history_offers', 'email')).toMatchObject({ authorized: true, blockedBy: 'no_contact' });
    expect(canContact(new Map(), facts, 'vaccination_reminders', 'phone_call')).toBe(true);
    // Fez 18 anos: o registro da mãe perde efeito e volta a valer o cadastro (todos os canais).
    const grown = { ...facts, isMinor: false, effectiveLegalGuardianIds: new Set<string>() };
    expect(canContact(latest, grown, 'vaccination_reminders', 'sms')).toBe(true);
    expect(authorizedChannels(latest.get('vaccination_reminders'), grown)).toEqual(CONSENT_CHANNELS);
    // O pedido para não receber vale sempre, também depois dos 18.
    expect(canContact(latest, grown, 'promotions', 'whatsapp')).toBe(false);
    // Curador de adulto curatelado continua valendo: o registro dele limita.
    expect(canContact(latest, { ...facts, isMinor: false }, 'vaccination_reminders', 'sms')).toBe(false);
    expect(
      of(consentStatuses(latest, { ...facts, active: false }), 'vaccination_reminders', 'whatsapp').blockedBy,
    ).toBe('inactive');
    expect(
      of(consentStatuses(new Map(), { ...facts, active: false }), 'vaccination_reminders', 'whatsapp').blockedBy,
    ).toBe('inactive');
  });

  it('unificação (ADR-0043): canais comuns, e o cadastro sem registro vale por todos', () => {
    const at = new Date();
    const c = (channels: LatestConsent['channels']): LatestConsent => ({
      channels,
      givenBy: 'self',
      givenByGuardianId: null,
      recordedAt: at,
    });
    expect(mergedChannels(c(['whatsapp', 'sms']), c(['sms', 'email']))).toEqual(['sms']);
    expect(mergedChannels(c([]), c(['sms']))).toEqual([]);
    expect(mergedChannels(c(['sms', 'email']), c(['sms']))).toBeNull();
    // O duplicado sem registro vale pelo cadastro: nada muda no correto.
    expect(mergedChannels(undefined, c(['sms']))).toBeNull();
    // O correto sem registro (todos) recebe o limite ou o "não quero receber" do duplicado.
    expect(mergedChannels(c(['sms']), undefined)).toEqual(['sms']);
    expect(mergedChannels(c([]), undefined)).toEqual([]);
    expect(mergedChannels(c([...CONSENT_CHANNELS]), undefined)).toBeNull();
  });
});

describe('a mãe já cadastrada (ADR-0040)', () => {
  const child: MotherMatchChild = { id: 'c', birthDate: '2015-03-10', guardianIds: [], dependentIds: [] };
  const mother: MotherCandidate = { id: 'm', status: 'active', sex: 'female', birthDate: '1990-05-01' };

  it('candidata plausível: ativa, outra pessoa, não masculina, adulta e de 12 a 60 anos mais velha', () => {
    expect(isPlausibleMother(child, mother, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, sex: 'not_informed' }, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, sex: null }, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, birthDate: null }, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, id: 'c' }, TODAY)).toBe(false);
    expect(isPlausibleMother(child, { ...mother, status: 'inactive' }, TODAY)).toBe(false);
    expect(isPlausibleMother(child, { ...mother, sex: 'male' }, TODAY)).toBe(false);
    expect(isPlausibleMother(child, { ...mother, birthDate: '2010-01-01' }, TODAY)).toBe(false);
    // 12 anos completos no nascimento do menor: vale; um dia antes, não.
    expect(isPlausibleMother(child, { ...mother, birthDate: '2003-03-10' }, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, birthDate: '2003-03-11' }, TODAY)).toBe(false);
    // Até 60 anos completos (61 no nascimento do menor já não serve).
    expect(isPlausibleMother(child, { ...mother, birthDate: '1954-03-11' }, TODAY)).toBe(true);
    expect(isPlausibleMother(child, { ...mother, birthDate: '1954-03-10' }, TODAY)).toBe(false);
  });

  it('um só cadastro plausível com data de nascimento: liga', () => {
    expect(motherMatch(child, [mother], TODAY)).toEqual({ outcome: 'linkable', motherId: 'm' });
    // O homônimo masculino ou inativo não atrapalha.
    const others = [mother, { ...mother, id: 'x', sex: 'male' }, { ...mother, id: 'y', status: 'inactive' }];
    expect(motherMatch(child, others, TODAY)).toEqual({ outcome: 'linkable', motherId: 'm' });
  });

  it('sem cadastro, homônimas, sem data e nenhum plausível', () => {
    expect(motherMatch(child, [], TODAY)).toEqual({ outcome: 'mother_not_found', motherId: null });
    expect(motherMatch(child, [{ ...mother, id: 'c' }], TODAY)).toEqual({
      outcome: 'mother_not_found',
      motherId: null,
    });
    expect(motherMatch(child, [mother, { ...mother, id: 'm2' }], TODAY)).toEqual({
      outcome: 'ambiguous',
      motherId: null,
    });
    // A homônima sem data também conta como plausível: duas são ambíguas.
    expect(motherMatch(child, [mother, { ...mother, id: 'm2', birthDate: null }], TODAY).outcome).toBe('ambiguous');
    expect(motherMatch(child, [{ ...mother, birthDate: null }], TODAY)).toEqual({
      outcome: 'mother_missing_birth_date',
      motherId: 'm',
    });
    expect(motherMatch(child, [{ ...mother, sex: 'male' }], TODAY)).toEqual({
      outcome: 'not_eligible',
      motherId: null,
    });
  });

  it('a única plausível que não pode ser ligada: já responsável, dependente do menor ou 4 responsáveis', () => {
    const blocked = (c: Partial<MotherMatchChild>) => motherMatch({ ...child, ...c }, [mother], TODAY).outcome;
    expect(blocked({ guardianIds: ['m'] })).toBe('not_eligible');
    expect(blocked({ dependentIds: ['m'] })).toBe('not_eligible');
    expect(blocked({ guardianIds: ['a', 'b', 'd', 'e'] })).toBe('not_eligible');
    expect(blocked({ guardianIds: ['a', 'b', 'd'] })).toBe('linkable');
  });
});
