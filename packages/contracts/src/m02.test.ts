import { describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  ageOn,
  AUDIT_ACTION_LABELS,
  AUDIT_ACTIONS,
  AUDIT_ENTITY_TYPE_LABELS,
  canRelationshipBeLegal,
  CepSchema,
  classifyPatientQuery,
  CnsSchema,
  ConsentRecordRequestSchema,
  ConsentTermDraftRequestSchema,
  CpfSchema,
  DEFAULT_SECURITY_SETTINGS,
  formatCpf,
  formatPhone,
  GuardianLinkRequestSchema,
  isLegalRelationshipValidFor,
  isMinorOn,
  isValidCns,
  isValidCpf,
  maskCns,
  maskCpf,
  maskEmail,
  maskForeignDocument,
  maskPhone,
  normalizePersonName,
  normalizePhone,
  PatientCreateRequestSchema,
  PatientDirectoryItemSchema,
  PatientDirectoryRequestSchema,
  PatientInactivateRequestSchema,
  PatientSearchRequestSchema,
  PatientUpdateRequestSchema,
  PERMISSION_CATALOG,
  problemCodeInfo,
  ProblemSchema,
  SecuritySettingsSchema,
  SENSITIVE_PERMISSION_CODES,
} from './index.js';

const issuesOf = (result: z.ZodSafeParseResult<unknown>) =>
  result.success ? [] : result.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
const pathsOf = (result: z.ZodSafeParseResult<unknown>) => issuesOf(result).map((i) => i.path);

/** CPFs válidos (dígitos verificadores corretos), só para testes. */
const CPF_A = '52998224725';
const CPF_B = '11144477735';
const UUID = '01900000-0000-7000-8000-000000000001';
const UUID_2 = '01900000-0000-7000-8000-000000000002';

const adult = {
  fullName: 'Maria  da Silva',
  birthDate: '1990-05-10',
  sex: 'female',
  cpf: '529.982.247-25',
  phones: [{ number: '(82) 98765-4321', whatsapp: true }],
} as const;

describe('Identificadores brasileiros (0.3.0)', () => {
  it('CPF: dígitos verificadores, sequências repetidas e máscara', () => {
    expect(isValidCpf('529.982.247-25')).toBe(true);
    expect(isValidCpf(CPF_B)).toBe(true);
    expect(isValidCpf('529.982.247-24')).toBe(false);
    expect(isValidCpf('111.111.111-11')).toBe(false);
    expect(isValidCpf('5299822472')).toBe(false);
    expect(isValidCpf('529a98224725')).toBe(false);
    expect(CpfSchema.parse(' 529.982.247-25 '.trim())).toBe(CPF_A);
    expect(CpfSchema.safeParse('000.000.000-00').success).toBe(false);
    expect(formatCpf(CPF_A)).toBe('529.982.247-25');
  });

  it('máscara curta: só os dígitos verificadores do CPF e os 2 últimos do CNS e do documento', () => {
    expect(maskCpf(CPF_A)).toBe('•••.•••.•••-25');
    expect(maskCns('987654321098766')).toBe('••• •••• •••• ••66');
    expect(maskForeignDocument('AB123456')).toBe('•••56');
    expect(maskPhone('+5582988881234')).toBe('(82) •••••-1234');
    expect(maskPhone('+351912345678')).toBe('+•••••5678');
    expect(maskEmail('maria@exemplo.com')).toBe('m•••@exemplo.com');
    expect(maskEmail('sem-arroba')).toBe('•••');
  });

  it('CNS: definitivo (1/2 + 000/001) e provisório (7/8/9) pela regra oficial', () => {
    expect(isValidCns('123456789010000')).toBe(true);
    expect(isValidCns('200000000010009')).toBe(true);
    expect(isValidCns('987 6543 2109 8766')).toBe(true);
    expect(isValidCns('700000000000005')).toBe(true);
    expect(isValidCns('700000000000004')).toBe(false);
    expect(isValidCns('123456789010001')).toBe(false);
    expect(isValidCns('323456789010000')).toBe(false);
    expect(CnsSchema.parse('987 6543 2109 8766')).toBe('987654321098766');
  });

  it('telefone: DDD válido, celular com 9, fixo de 2 a 5, internacional em E.164', () => {
    expect(normalizePhone('(82) 98765-4321')).toBe('+5582987654321');
    expect(normalizePhone('82 3221-1234')).toBe('+558232211234');
    expect(normalizePhone('+55 82 98765-4321')).toBe('+5582987654321');
    expect(normalizePhone('+1 415 555 2671')).toBe('+14155552671');
    expect(normalizePhone('(20) 98765-4321')).toBeNull();
    expect(normalizePhone('(82) 88765-4321')).toBeNull();
    expect(normalizePhone('(82) 9876-5432')).toBeNull();
    expect(normalizePhone('ramal 22')).toBeNull();
    expect(formatPhone('+5582987654321')).toBe('(82) 98765-4321');
  });

  it('CEP: 8 dígitos com ou sem hífen', () => {
    expect(CepSchema.parse('57000-000')).toBe('57000000');
    expect(CepSchema.safeParse('5700-000').success).toBe(false);
  });
});

describe('Idade e nomes', () => {
  it('idade completa e maioridade no dia do aniversário', () => {
    expect(ageOn('2008-11-12', '2026-11-12')).toBe(18);
    expect(ageOn('2008-11-13', '2026-11-12')).toBe(17);
    expect(isMinorOn('2008-11-13', '2026-11-12')).toBe(true);
    expect(isMinorOn('2008-11-12', '2026-11-12')).toBe(false);
    expect(ageOn('2008-02-29', '2026-02-28')).toBe(17);
    expect(ageOn('2008-02-29', '2026-03-01')).toBe(18);
  });

  it('nome normalizado para busca: sem acento, minúsculas, apóstrofo e ponto removidos', () => {
    expect(normalizePersonName('  José D’Ávila-Souza Jr. ')).toBe('jose davila souza jr');
    expect(normalizePersonName('ÂNGELA   MARIA')).toBe('angela maria');
  });

  it('parentescos que podem ser legais e para qual idade', () => {
    expect(canRelationshipBeLegal('mother')).toBe(true);
    expect(canRelationshipBeLegal('grandparent')).toBe(false);
    expect(isLegalRelationshipValidFor('mother', true)).toBe(true);
    expect(isLegalRelationshipValidFor('mother', false)).toBe(false);
    expect(isLegalRelationshipValidFor('curator', false)).toBe(true);
    expect(isLegalRelationshipValidFor('curator', true)).toBe(false);
  });
});

describe('Busca de pacientes', () => {
  it('classifica o termo: nome, CPF (e telefone), CNS, telefone ou inválido', () => {
    expect(classifyPatientQuery('Ana  Sou')).toEqual({ kind: 'name', terms: ['ana', 'sou'] });
    expect(classifyPatientQuery('an')).toEqual({ kind: 'invalid' });
    // 0.3.3: palavras de 1 letra não contam e ao menos uma palavra precisa de 3+ letras.
    expect(classifyPatientQuery('a a a')).toEqual({ kind: 'invalid' });
    expect(classifyPatientQuery('ab cd')).toEqual({ kind: 'invalid' });
    expect(classifyPatientQuery('Maria D Silva')).toEqual({ kind: 'name', terms: ['maria', 'silva'] });
    expect(classifyPatientQuery('Ana de Sá')).toEqual({ kind: 'name', terms: ['ana', 'de', 'sa'] });
    expect(classifyPatientQuery('ana 12')).toEqual({ kind: 'invalid' });
    expect(classifyPatientQuery('529.982.247-25')).toMatchObject({ kind: 'cpf_or_phone', cpf: CPF_A });
    expect(classifyPatientQuery('987 6543 2109 8766')).toEqual({ kind: 'cns', cns: '987654321098766' });
    expect(classifyPatientQuery('(82) 98765-4321')).toEqual({ kind: 'phone', phone: '+5582987654321' });
    expect(classifyPatientQuery('5582987654321')).toEqual({ kind: 'phone', phone: '+5582987654321' });
    expect(classifyPatientQuery('12345')).toEqual({ kind: 'invalid' });
  });

  it('exige termo OU documento estrangeiro, nunca os dois', () => {
    expect(PatientSearchRequestSchema.safeParse({ query: 'maria' }).success).toBe(true);
    expect(pathsOf(PatientSearchRequestSchema.safeParse({}))).toEqual(['query']);
    expect(pathsOf(PatientSearchRequestSchema.safeParse({ query: 'ma' }))).toEqual(['query']);
    const doc = { type: 'passport', country: 'pt', number: 'ab 123.456' };
    const parsed = PatientSearchRequestSchema.parse({ foreignDocument: doc });
    expect(parsed.foreignDocument).toEqual({ type: 'passport', country: 'PT', number: 'AB123456' });
    expect(parsed.includeInactive).toBe(false);
    expect(PatientSearchRequestSchema.safeParse({ query: 'maria', foreignDocument: doc }).success).toBe(false);
  });
});

describe('Cadastro de pessoa', () => {
  it('adulto completo: normaliza nome, CPF e telefone', () => {
    const parsed = PatientCreateRequestSchema.parse(adult);
    expect(parsed.fullName).toBe('Maria da Silva');
    expect(parsed.cpf).toBe(CPF_A);
    expect(parsed.phones).toEqual([{ number: '+5582987654321', whatsapp: true }]);
    expect(parsed.isPatient).toBe(true);
    expect(parsed.guardians).toEqual([]);
  });

  it('CPF obrigatório para todos, salvo documento estrangeiro ou "ainda sem CPF" (decisão 4)', () => {
    const { cpf: _cpf, ...withoutCpf } = adult;
    expect(issuesOf(PatientCreateRequestSchema.safeParse(withoutCpf))).toEqual([
      {
        path: 'cpf',
        message: 'Informe o CPF (ou o documento estrangeiro; menor sem o número: marque "ainda sem CPF")',
      },
    ]);
    const foreign = { type: 'passport', country: 'AR', number: 'AAB123456' };
    expect(PatientCreateRequestSchema.safeParse({ ...withoutCpf, foreignDocument: foreign }).success).toBe(true);
    expect(PatientCreateRequestSchema.safeParse({ ...withoutCpf, cpfPending: true }).success).toBe(true);
  });

  it('"ainda sem CPF" exige a data de nascimento e não convive com o CPF', () => {
    const { cpf: _cpf, birthDate: _b, ...bare } = adult;
    expect(pathsOf(PatientCreateRequestSchema.safeParse({ ...bare, cpfPending: true }))).toEqual(['birthDate']);
    expect(pathsOf(PatientCreateRequestSchema.safeParse({ ...adult, cpfPending: true }))).toEqual(['cpfPending']);
  });

  it('nome: só letras e pontuação de nome; mãe não declarada exclui o nome da mãe', () => {
    expect(pathsOf(PatientCreateRequestSchema.safeParse({ ...adult, fullName: 'Maria 2' }))).toEqual(['fullName']);
    expect(
      pathsOf(PatientCreateRequestSchema.safeParse({ ...adult, motherName: 'Ana', motherUndeclared: true })),
    ).toEqual(['motherUndeclared']);
  });

  it('telefones: no máximo 2 e sem repetir o mesmo número em formatos diferentes', () => {
    const phones = [
      { number: '(82) 98765-4321', whatsapp: true },
      { number: '+55 82 98765-4321', whatsapp: false },
    ];
    expect(pathsOf(PatientCreateRequestSchema.safeParse({ ...adult, phones }))).toEqual(['phones']);
  });

  it('responsável: pessoa existente OU nova, legal só nos parentescos permitidos', () => {
    const child = { fullName: 'Pedro da Silva', birthDate: '2024-01-10', sex: 'male', cpfPending: true };
    const ok = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [{ newGuardian: adult, relationship: 'mother', isLegal: true, isFinancial: true }],
    });
    expect(ok.success).toBe(true);
    expect(ok.data?.guardians[0]?.newGuardian?.isPatient).toBe(false);

    const both = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [{ guardianId: UUID, newGuardian: adult, relationship: 'mother', isLegal: true, isFinancial: false }],
    });
    expect(pathsOf(both)).toEqual(['guardians.0.guardianId']);

    const grandma = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [{ guardianId: UUID, relationship: 'grandparent', isLegal: true, isFinancial: true }],
    });
    expect(issuesOf(grandma)).toEqual([
      { path: 'guardians.0.isLegal', message: 'Este parentesco só pode ser responsável financeiro' },
    ]);

    const none = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [{ guardianId: UUID, relationship: 'other', isLegal: false, isFinancial: false }],
    });
    expect(pathsOf(none)).toEqual(['guardians.0.isLegal']);

    const { cpf: _cpf, ...motherWithoutCpf } = adult;
    const nested = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [{ newGuardian: motherWithoutCpf, relationship: 'mother', isLegal: true, isFinancial: false }],
    });
    expect(pathsOf(nested)).toEqual(['guardians.0.newGuardian.cpf']);

    const repeated = PatientCreateRequestSchema.safeParse({
      ...child,
      guardians: [
        { guardianId: UUID, relationship: 'mother', isLegal: true, isFinancial: false },
        { guardianId: UUID, relationship: 'father', isLegal: true, isFinancial: false },
      ],
    });
    expect(pathsOf(repeated)).toEqual(['guardians']);
  });

  it('consentimento inicial do responsável aponta um responsável legal do mesmo corpo', () => {
    const child = { fullName: 'Pedro da Silva', birthDate: '2024-01-10', sex: 'male', cpfPending: true };
    const guardians = [
      { guardianId: UUID, relationship: 'mother', isLegal: true, isFinancial: false },
      { guardianId: UUID_2, relationship: 'grandparent', isLegal: false, isFinancial: true },
    ];
    const consent = (givenByGuardianIndex: number) => ({
      purpose: 'vaccination_reminders',
      channels: ['whatsapp'],
      termId: UUID,
      givenBy: 'guardian',
      givenByGuardianIndex,
      method: 'verbal_in_person',
    });
    expect(PatientCreateRequestSchema.safeParse({ ...child, guardians, initialConsents: [consent(0)] }).success).toBe(
      true,
    );
    expect(
      pathsOf(PatientCreateRequestSchema.safeParse({ ...child, guardians, initialConsents: [consent(1)] })),
    ).toEqual(['initialConsents.0.givenByGuardianIndex']);
  });

  it('vínculo avulso: mesmas regras e confirmação de duplicidade', () => {
    const parsed = GuardianLinkRequestSchema.parse({
      guardianId: UUID,
      relationship: 'curator',
      isLegal: true,
      isFinancial: false,
    });
    expect(parsed.acknowledgedDuplicateIds).toEqual([]);
    expect(
      GuardianLinkRequestSchema.safeParse({ relationship: 'mother', isLegal: true, isFinancial: false }).success,
    ).toBe(false);
  });

  it('alteração: exige version e ao menos um campo; só compara campos enviados juntos', () => {
    expect(PatientUpdateRequestSchema.safeParse({ socialName: 'Mari', version: 3 }).success).toBe(true);
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ version: 3 }))).toEqual(['']);
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ socialName: 'Mari' }))).toEqual(['version']);
    // "ainda sem CPF" sem a data no corpo: a API confere com a data gravada.
    expect(PatientUpdateRequestSchema.safeParse({ cpfPending: true, version: 1 }).success).toBe(true);
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ cpfPending: true, birthDate: null, version: 1 }))).toEqual([
      'birthDate',
    ]);
  });

  it('alteração (0.3.1): responsáveis novos na mesma transação; confirmação de duplicidade sozinha não basta', () => {
    const guardian = { guardianId: '01890000-0000-7000-8000-000000000001', relationship: 'mother' } as const;
    const withGuardian = PatientUpdateRequestSchema.safeParse({
      birthDate: '2015-04-02',
      guardians: [{ ...guardian, isLegal: true, isFinancial: true }],
      version: 2,
    });
    expect(withGuardian.success).toBe(true);
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ acknowledgedDuplicateIds: [], version: 2 }))).toEqual(['']);
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ guardians: [], version: 2 }))).toEqual(['guardians']);
    const repeated = { ...guardian, isLegal: true, isFinancial: false };
    expect(pathsOf(PatientUpdateRequestSchema.safeParse({ guardians: [repeated, repeated], version: 2 }))).toEqual([
      'guardians',
    ]);
  });

  it('inativação: campos exigidos por motivo', () => {
    expect(PatientInactivateRequestSchema.safeParse({ reason: 'titular_request', version: 1 }).success).toBe(true);
    expect(pathsOf(PatientInactivateRequestSchema.safeParse({ reason: 'duplicate', version: 1 }))).toEqual([
      'duplicateOfId',
    ]);
    expect(pathsOf(PatientInactivateRequestSchema.safeParse({ reason: 'deceased', version: 1 }))).toEqual([
      'deceasedOn',
    ]);
    expect(pathsOf(PatientInactivateRequestSchema.safeParse({ reason: 'other', version: 1 }))).toEqual(['note']);
    expect(
      pathsOf(
        PatientInactivateRequestSchema.safeParse({ reason: 'other', note: 'x y z', duplicateOfId: UUID, version: 1 }),
      ),
    ).toEqual(['duplicateOfId']);
  });
});

describe('Consentimentos', () => {
  const base = { purpose: 'promotions', givenBy: 'self', method: 'digital' } as const;

  it('canal autorizado exige termo; revogar tudo não', () => {
    expect(pathsOf(ConsentRecordRequestSchema.safeParse({ ...base, channels: ['sms'] }))).toEqual(['termId']);
    expect(ConsentRecordRequestSchema.safeParse({ ...base, channels: [] }).success).toBe(true);
    expect(ConsentRecordRequestSchema.safeParse({ ...base, channels: ['sms'], termId: UUID }).success).toBe(true);
    expect(pathsOf(ConsentRecordRequestSchema.safeParse({ ...base, channels: ['sms', 'sms'], termId: UUID }))).toEqual([
      'channels',
    ]);
  });

  it('responsável exige o id do responsável; o titular não o envia', () => {
    const guardian = { ...base, givenBy: 'guardian', channels: [] } as const;
    expect(pathsOf(ConsentRecordRequestSchema.safeParse(guardian))).toEqual(['givenByGuardianId']);
    expect(ConsentRecordRequestSchema.safeParse({ ...guardian, givenByGuardianId: UUID }).success).toBe(true);
    expect(pathsOf(ConsentRecordRequestSchema.safeParse({ ...base, channels: [], givenByGuardianId: UUID }))).toEqual([
      'givenByGuardianId',
    ]);
  });

  it('rascunho de termo: texto de 20 caracteres em diante', () => {
    expect(ConsentTermDraftRequestSchema.safeParse({ purpose: 'promotions', body: 'curto' }).success).toBe(false);
    expect(
      ConsentTermDraftRequestSchema.safeParse({ purpose: 'promotions', body: 'Autorizo o envio de ofertas.' }).success,
    ).toBe(true);
  });
});

describe('Catálogos do M02', () => {
  it('permissões novas: escrita e mostrar completo, nenhuma sensível nem só de rede', () => {
    const byCode = new Map(PERMISSION_CATALOG.map((p) => [p.code, p]));
    for (const code of ['patients.write', 'patients.identifiers.reveal'] as const) {
      expect(byCode.get(code)).toMatchObject({ module: 'patients', sensitive: false, networkOnly: false });
      expect(SENSITIVE_PERMISSION_CODES).not.toContain(code);
    }
  });

  it('códigos de erro com status e campo', () => {
    expect(problemCodeInfo('patient.cpf_duplicate')).toMatchObject({ status: 409, field: 'cpf' });
    expect(problemCodeInfo('patient.usage_limit_reached').status).toBe(429);
    expect(problemCodeInfo('resource.version_conflict')).toMatchObject({ status: 409, field: 'version' });
    expect(problemCodeInfo('consent.term_invalid')).toMatchObject({ status: 422, field: 'termId' });
  });

  it('Problem aceita o cadastro existente e os candidatos de duplicidade', () => {
    const problem = {
      type: 'about:blank',
      title: 'x',
      status: 409,
      code: 'patient.possible_duplicate',
      duplicates: [
        {
          id: UUID,
          displayName: 'Maria da Silva',
          birthDate: '1990-05-10',
          cpfHint: '•••.•••.•••-25',
          registeredUnitName: 'Unidade Centro',
          status: 'active',
          reason: 'name_and_birth_date',
        },
      ],
    };
    expect(ProblemSchema.safeParse(problem).success).toBe(true);
    expect(ProblemSchema.safeParse({ ...problem, code: 'patient.cpf_duplicate', existingId: UUID }).success).toBe(true);
  });

  it('toda ação nova tem rótulo, e os tipos de entidade novos também', () => {
    for (const action of AUDIT_ACTIONS.filter((a) => a.startsWith('patient.') || a.startsWith('consent_term.'))) {
      expect(AUDIT_ACTION_LABELS[action].length, action).toBeGreaterThan(5);
    }
    expect(AUDIT_ENTITY_TYPE_LABELS.patient).toBe('Paciente');
  });

  it('configurações: "MFA para todos" desligado e limites padrão; por hora não passa do por dia', () => {
    expect(DEFAULT_SECURITY_SETTINGS.mfaRequiredForAll).toBe(false);
    const bad = { ...DEFAULT_SECURITY_SETTINGS, identifierRevealsPerHour: 200, identifierRevealsPerDay: 100 };
    expect(pathsOf(SecuritySettingsSchema.safeParse(bad))).toEqual(['identifierRevealsPerHour']);
  });
});

describe('Papéis e permissões de pacientes (0.3.3)', () => {
  it('cadastrar pacientes ou mostrar documentos completos exige também consultar pacientes', async () => {
    const { CreateRoleRequestSchema, UpdateRoleRequestSchema } = await import('./access.js');
    const base = { name: 'Papel de teste', scope: 'unit' as const };
    const paths = (r: { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }) =>
      r.success ? [] : r.error!.issues.map((i) => i.path.join('.'));
    expect(paths(CreateRoleRequestSchema.safeParse({ ...base, permissions: ['patients.write'] }))).toEqual([
      'permissions',
    ]);
    expect(paths(CreateRoleRequestSchema.safeParse({ ...base, permissions: ['patients.identifiers.reveal'] }))).toEqual(
      ['permissions'],
    );
    expect(
      CreateRoleRequestSchema.safeParse({ ...base, permissions: ['patients.read', 'patients.write'] }).success,
    ).toBe(true);
    expect(paths(UpdateRoleRequestSchema.safeParse({ permissions: ['patients.write'] }))).toEqual(['permissions']);
  });
});

describe('A lista com a busca junto (0.96.0, ADR-0073)', () => {
  it('o termo é opcional; em branco é a lista; o incompleto é recusado no campo', () => {
    expect(PatientDirectoryRequestSchema.parse({})).toEqual({ page: 1, pageSize: 50, status: 'active' });
    expect(PatientDirectoryRequestSchema.parse({ query: '  ' }).query).toBe('');
    expect(PatientDirectoryRequestSchema.parse({ query: ' Ana  Exemplo ', pageSize: 25 })).toMatchObject({
      query: 'Ana  Exemplo',
      pageSize: 25,
    });
    for (const query of ['ab', '123', 'ana 1', '529.982.247-24'])
      expect(pathsOf(PatientDirectoryRequestSchema.safeParse({ query })), query).toEqual(['query']);
    for (const campo of [{ page: 0 }, { pageSize: 30 }, { initial: 'Á' }, { status: 'x' }, { registeredUnitId: 'x' }])
      expect(pathsOf(PatientDirectoryRequestSchema.safeParse(campo))).toEqual(Object.keys(campo));
  });

  it('o item diz as pendências, se a conferência foi completa e por quem a pessoa veio', () => {
    const item = {
      id: UUID,
      displayName: 'Clara Exemplo',
      birthDate: '2020-05-10',
      age: 6,
      isMinor: true,
      isPatient: true,
      cpfHint: null,
      registeredUnitName: 'Unidade Exemplo',
      status: 'active',
      hasPendingIssues: true,
      pendingIssues: [{ code: 'cpf_pending_minor', label: 'Menor ainda sem CPF' }],
      pendingIssuesChecked: true,
      guardianMatch: { source: 'guardian', displayName: 'Ana Exemplo', relationship: 'mother', isLegal: true },
    };
    expect(PatientDirectoryItemSchema.parse(item)).toEqual(item);
    const pelaFicha = { ...item, guardianMatch: { source: 'mother_on_record', displayName: 'Ana Exemplo' } };
    expect(PatientDirectoryItemSchema.parse(pelaFicha)).toEqual(pelaFicha);
    expect(PatientDirectoryItemSchema.safeParse({ ...item, guardianMatch: { source: 'outro' } }).success).toBe(false);
  });
});
