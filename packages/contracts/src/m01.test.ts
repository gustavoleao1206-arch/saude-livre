import { describe, expect, expectTypeOf, it } from 'vitest';
import { z } from 'zod';
import * as contracts from './index.js';
import {
  ASSIGNABLE_ROLES_BATCH_MAX,
  AssignableRolesByUnitQuerySchema,
  AssignableRolesByUnitSchema,
  AssignableRolesQuerySchema,
  AuditEventListQuerySchema,
  AuditEventSchema,
  ChangePasswordRequestSchema,
  CnpjSchema,
  CnpjValueSchema,
  CreateLegalEntityRequestSchema,
  CreateRoleRequestSchema,
  CreateUnitRequestSchema,
  CreateUserRequestSchema,
  CursorQuerySchema,
  DEFAULT_SECURITY_SETTINGS,
  EmailSchema,
  cnpjEstablishment,
  formatCnpj,
  isNetworkOnlyPermission,
  isValidCnpj,
  LegalEntityListQuerySchema,
  LegalEntitySchema,
  LoginRequestSchema,
  MfaEnrollConfirmRequestSchema,
  MfaVerifyRequestSchema,
  NETWORK_ONLY_PERMISSION_CODES,
  NewPasswordSchema,
  normalizeCnpj,
  PERMISSION_CATALOG,
  PERMISSION_CODES,
  PermissionSchema,
  PROBLEM_CODE_VALUES,
  PROBLEM_CODES,
  ProblemSchema,
  RecoveryCodeSchema,
  ReplaceMembershipsRequestSchema,
  SecuritySettingsSchema,
  TotpCodeSchema,
  UnitListQuerySchema,
  UpdateLegalEntityRequestSchema,
  UpdateRoleRequestSchema,
  UpdateSecuritySettingsRequestSchema,
  UpdateUnitRequestSchema,
  UpdateUserRequestSchema,
  UserListQuerySchema,
  UserOptionsQuerySchema,
  type AuditEventListQuery,
  type CursorQuery,
  type LegalEntityListQuery,
  type ProblemCode,
  type UnitListQuery,
  type UserListQuery,
} from './index.js';

/** Monta texto com um caractere pelo código (evita caracteres invisíveis literais no fonte). */
const ch = (codePoint: number) => String.fromCodePoint(codePoint);
const messagesOf = (result: { success: boolean; error?: z.ZodError }) =>
  (result.error?.issues ?? []).map((i) => ({ path: i.path.join('.'), message: i.message }));

/** Implementação independente do DV do CNPJ (valor = ASCII − 48), para gerar casos de teste. */
const cnpjWithCheckDigits = (base12: string): string => {
  const dv = (base: string, weights: number[]) => {
    const sum = [...base].reduce((acc, c, i) => acc + (c.charCodeAt(0) - 48) * (weights[i] ?? 0), 0);
    return sum % 11 < 2 ? 0 : 11 - (sum % 11);
  };
  const d1 = dv(base12, [5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  const d2 = dv(base12 + d1, [6, 5, 4, 3, 2, 9, 8, 7, 6, 5, 4, 3, 2]);
  return `${base12}${d1}${d2}`;
};

// CNPJs de teste gerados pelo algoritmo (fictícios).
const CNPJ_OK = '11222333000181';
/** Exemplo oficial da Receita Federal para o CNPJ alfanumérico. */
const CNPJ_ALNUM_OK = '12ABC34501DE35';

describe('CNPJ numérico e alfanumérico (IN RFB 2.229/2024)', () => {
  it('valida dígitos verificadores, com e sem máscara (numérico)', () => {
    expect(isValidCnpj(CNPJ_OK)).toBe(true);
    expect(isValidCnpj('11.222.333/0001-81')).toBe(true);
    expect(isValidCnpj('11222333000182')).toBe(false);
    expect(isValidCnpj('00000000000000')).toBe(false);
    expect(isValidCnpj('123')).toBe(false);
  });

  it('aceita o exemplo oficial alfanumérico, com máscara e em minúsculas', () => {
    expect(isValidCnpj(CNPJ_ALNUM_OK)).toBe(true);
    expect(CnpjSchema.parse('12.ABC.345/01DE-35')).toBe(CNPJ_ALNUM_OK);
    expect(CnpjSchema.parse(' 12.abc.345/01de-35 ')).toBe(CNPJ_ALNUM_OK);
  });

  it('aceita CNPJ alfanumérico calculado pelo algoritmo', () => {
    const generated = cnpjWithCheckDigits('A1B2C3D4E5F6');
    expect(generated).toMatch(/^A1B2C3D4E5F6\d{2}$/);
    expect(isValidCnpj(generated)).toBe(true);
    expect(CnpjSchema.parse(formatCnpj(generated).toLowerCase())).toBe(generated);
    // Para dígitos o algoritmo novo coincide com o antigo.
    expect(cnpjWithCheckDigits('112223330001')).toBe(CNPJ_OK);
  });

  it('rejeita DV errado, letras nos DVs, caracteres fora da máscara e texto com CNPJ dentro', () => {
    const invalid = [
      '12ABC34501DE36',
      '12ABC34501DEA5',
      'tel 11.222.333/0001-81',
      '11.222.333/0001-81 xyz',
      '11#222.333/0001-81',
      '11_222_333_0001_81',
      'AAAAAAAAAAAAAA',
      '',
    ];
    for (const value of invalid) {
      expect(CnpjSchema.safeParse(value).success, value).toBe(false);
      expect(isValidCnpj(value), value).toBe(false);
    }
    expect(messagesOf(CnpjSchema.safeParse('11#222'))).toEqual([{ path: '', message: 'CNPJ inválido' }]);
  });

  it('normaliza e formata ambos os tipos', () => {
    expect(CnpjSchema.parse('11.222.333/0001-81')).toBe(CNPJ_OK);
    expect(formatCnpj(CNPJ_OK)).toBe('11.222.333/0001-81');
    expect(formatCnpj(CNPJ_ALNUM_OK)).toBe('12.ABC.345/01DE-35');
    expect(normalizeCnpj('12.abc.345/01de-35')).toBe(CNPJ_ALNUM_OK);
  });

  it('diz se é matriz ou filial pelo número de ordem, com ou sem máscara', () => {
    expect(cnpjEstablishment(CNPJ_OK)).toBe('head_office');
    expect(cnpjEstablishment('11.222.333/0001-81')).toBe('head_office');
    expect(cnpjEstablishment(cnpjWithCheckDigits('112223330002'))).toBe('branch');
    expect(cnpjEstablishment(CNPJ_ALNUM_OK)).toBe('branch');
  });

  it('resposta aceita CNPJ normalizado numérico ou alfanumérico (sem transform)', () => {
    expect(CnpjValueSchema.safeParse(CNPJ_ALNUM_OK).success).toBe(true);
    expect(LegalEntitySchema.shape.cnpj.safeParse(CNPJ_OK).success).toBe(true);
    expect(LegalEntitySchema.shape.cnpj.safeParse('12.ABC.345/01DE-35').success).toBe(false);
  });

  it('pessoa jurídica: tradeName ausente, null ou vazio vira null', () => {
    const base = { cnpj: CNPJ_OK, corporateName: 'Clínica Exemplo Ltda' };
    expect(CreateLegalEntityRequestSchema.parse(base).tradeName).toBeNull();
    expect(CreateLegalEntityRequestSchema.parse({ ...base, tradeName: '' }).tradeName).toBeNull();
    expect(CreateLegalEntityRequestSchema.parse({ ...base, tradeName: '   ' }).tradeName).toBeNull();
    expect(CreateLegalEntityRequestSchema.parse({ ...base, tradeName: 'Clínica' }).tradeName).toBe('Clínica');
    expect(CreateLegalEntityRequestSchema.safeParse({ ...base, tradeName: 'x' }).success).toBe(false);
    expect(UpdateLegalEntityRequestSchema.parse({ tradeName: '' })).toEqual({ tradeName: null });
  });
});

describe('Unidade', () => {
  const base = {
    legalEntityId: '0195f3a0-0000-7000-8000-000000000001',
    name: 'Unidade Centro',
    code: 'mcz-01',
    city: 'Maceió',
    uf: 'AL',
    timezone: 'America/Maceio',
  };

  it('normaliza o código e aceita CNES ausente ou vazio', () => {
    const parsed = CreateUnitRequestSchema.parse(base);
    expect(parsed.code).toBe('MCZ-01');
    expect(parsed.cnes).toBeNull();
    expect(CreateUnitRequestSchema.parse({ ...base, cnes: '' }).cnes).toBeNull();
    expect(CreateUnitRequestSchema.parse({ ...base, cnes: '123.456-7' }).cnes).toBe('1234567');
    expect(CreateUnitRequestSchema.safeParse({ ...base, cnes: '12345' }).success).toBe(false);
    expect(CreateUnitRequestSchema.safeParse({ ...base, cnes: 'abc1234567' }).success).toBe(false);
  });

  it('rejeita fuso fora do Brasil e UF inexistente, com mensagem própria', () => {
    expect(messagesOf(CreateUnitRequestSchema.safeParse({ ...base, timezone: 'Europe/Lisbon' }))).toEqual([
      { path: 'timezone', message: 'Selecione o fuso horário' },
    ]);
    expect(messagesOf(CreateUnitRequestSchema.safeParse({ ...base, uf: 'XX' }))).toEqual([
      { path: 'uf', message: 'Selecione a UF' },
    ]);
  });

  it('atualização exige ao menos um campo e aceita cnes vazio como null', () => {
    expect(UpdateUnitRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateUnitRequestSchema.parse({ cnes: '' })).toEqual({ cnes: null });
  });
});

describe('Mensagens em português (locale do Zod configurado pelo pacote)', () => {
  it('campo obrigatório ausente gera mensagem em português', () => {
    const issues = messagesOf(CreateUnitRequestSchema.safeParse({}));
    expect(issues).toContainEqual({ path: 'name', message: 'Campo obrigatório' });
    expect(issues).toContainEqual({ path: 'city', message: 'Campo obrigatório' });
    expect(issues).toContainEqual({ path: 'legalEntityId', message: 'Selecione o CNPJ' });
    for (const issue of issues) expect(issue.message).not.toMatch(/Invalid|expected|received|Too small/i);
  });

  it('esquemas fora do pacote também saem em português (configuração global)', () => {
    const r = z.object({ idade: z.number(), nome: z.string().min(3) }).safeParse({ idade: 'x', nome: 'a' });
    const msgs = messagesOf(r).map((i) => i.message);
    expect(msgs).toContain('Informe ao menos 3 caracteres');
    expect(msgs.join(' ')).not.toMatch(/Invalid|expected|received/);
  });

  it('mantém as mensagens customizadas dos esquemas', () => {
    expect(messagesOf(CnpjSchema.safeParse('11222333000182'))[0]?.message).toBe('CNPJ inválido');
    expect(messagesOf(LoginRequestSchema.safeParse({ email: 'x', password: '' }))).toEqual([
      { path: 'email', message: 'E-mail inválido' },
      { path: 'password', message: 'Informe a senha' },
    ]);
    expect(
      messagesOf(CreateUserRequestSchema.safeParse({ name: 'Pessoa', email: 'p@x.com', memberships: [] })),
    ).toEqual([{ path: 'memberships', message: 'Adicione ao menos um vínculo' }]);
  });
});

describe('Autenticação', () => {
  it('e-mail é normalizado para minúsculas', () => {
    expect(EmailSchema.parse('  Pessoa@Exemplo.COM ')).toBe('pessoa@exemplo.com');
    expect(LoginRequestSchema.safeParse({ email: 'x', password: 'y' }).success).toBe(false);
  });

  it('senha nova: mínimo 12 e máximo 128', () => {
    expect(NewPasswordSchema.safeParse('curta').success).toBe(false);
    expect(NewPasswordSchema.safeParse('a'.repeat(12)).success).toBe(true);
    expect(NewPasswordSchema.safeParse('a'.repeat(129)).success).toBe(false);
  });

  it('troca de senha pelo usuário exige senha nova diferente da atual', () => {
    const same = ChangePasswordRequestSchema.safeParse({
      currentPassword: 'a'.repeat(12),
      newPassword: 'a'.repeat(12),
    });
    expect(messagesOf(same)).toEqual([{ path: 'newPassword', message: 'A nova senha deve ser diferente da atual' }]);
  });

  it('TOTP remove espaços antes de validar', () => {
    expect(TotpCodeSchema.parse('123 456')).toBe('123456');
    expect(TotpCodeSchema.parse(' 123456 ')).toBe('123456');
    expect(TotpCodeSchema.safeParse('12345').success).toBe(false);
    expect(TotpCodeSchema.safeParse('12345a').success).toBe(false);
  });

  it('código de recuperação aceita sem hífen, com espaço e minúsculas; sai como XXXXX-XXXXX', () => {
    expect(RecoveryCodeSchema.parse('abcde12345')).toBe('ABCDE-12345');
    expect(RecoveryCodeSchema.parse('ABCDE 12345')).toBe('ABCDE-12345');
    expect(RecoveryCodeSchema.parse(' abcde-12345 ')).toBe('ABCDE-12345');
    expect(RecoveryCodeSchema.safeParse('ABCD-12345').success).toBe(false);
    expect(RecoveryCodeSchema.safeParse('ABCDE_12345').success).toBe(false);
  });

  it('MFA aceita código TOTP ou de recuperação; rememberDevice padrão true', () => {
    expect(MfaVerifyRequestSchema.parse({ code: '123 456' })).toEqual({ code: '123456', rememberDevice: true });
    expect(MfaVerifyRequestSchema.parse({ recoveryCode: 'abcde-12345', rememberDevice: false })).toEqual({
      recoveryCode: 'ABCDE-12345',
      rememberDevice: false,
    });
    expect(MfaVerifyRequestSchema.safeParse({ code: '12345' }).success).toBe(false);
    expect(MfaEnrollConfirmRequestSchema.parse({ code: '123456' })).toEqual({ code: '123456', rememberDevice: true });
  });

  it('MFA sem código (ou com os dois) dá erro no campo code, em português', () => {
    expect(messagesOf(MfaVerifyRequestSchema.safeParse({}))).toEqual([
      { path: 'code', message: 'Informe o código do aplicativo ou um código de recuperação' },
    ]);
    expect(messagesOf(MfaVerifyRequestSchema.safeParse({ code: '123456', recoveryCode: 'ABCDE-12345' }))).toEqual([
      { path: 'code', message: 'Informe só um dos códigos' },
    ]);
  });
});

describe('Texto (cleanText / cleanMultilineText)', () => {
  const role = '0195f3a0-0000-7000-8000-0000000000a1';
  const user = (name: string) =>
    CreateUserRequestSchema.safeParse({ name, email: 'p@x.com', memberships: [{ roleId: role, unitId: null }] });

  it('rejeita C0, C1, bidi, largura zero, hífen suave e BOM', () => {
    for (const cp of [0x0000, 0x0009, 0x001b, 0x007f, 0x0085, 0x009f, 0x00ad, 0x200b, 0x200e, 0x202e, 0x2066, 0xfeff]) {
      expect(user(`Ana${ch(cp)}Maria`).success, `U+${cp.toString(16)}`).toBe(false);
    }
  });

  it('rejeita nome só com caracteres invisíveis', () => {
    expect(user(ch(0x200b) + ch(0x200b)).success).toBe(false);
  });

  it('normaliza para NFC e aceita acentos', () => {
    const nfd = `Joa${ch(0x0303)}o Lea${ch(0x0303)}o`;
    const parsed = user(nfd);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.name).toBe('João Leão'.normalize('NFC'));
    expect(parsed.data?.name).toBe(nfd.normalize('NFC'));
  });

  it('descrição de papel aceita várias linhas (\\r\\n vira \\n) e vazio vira null', () => {
    const base = { name: 'Papel', scope: 'unit', permissions: ['dashboard.view'] } as const;
    expect(CreateRoleRequestSchema.parse({ ...base, description: 'linha 1\r\nlinha 2\tfim' }).description).toBe(
      'linha 1\nlinha 2\tfim',
    );
    expect(CreateRoleRequestSchema.parse({ ...base, description: '' }).description).toBeNull();
    expect(CreateRoleRequestSchema.safeParse({ ...base, description: `a${ch(0x202e)}b` }).success).toBe(false);
  });
});

describe('Usuários e vínculos', () => {
  const role = '0195f3a0-0000-7000-8000-0000000000a1';
  const unit = '0195f3a0-0000-7000-8000-0000000000b1';

  it('rejeita vínculos repetidos', () => {
    const dup = {
      memberships: [
        { roleId: role, unitId: unit },
        { roleId: role, unitId: unit },
      ],
    };
    expect(ReplaceMembershipsRequestSchema.safeParse(dup).success).toBe(false);
  });

  it('cadastro exige ao menos um vínculo', () => {
    expect(CreateUserRequestSchema.safeParse({ name: 'Pessoa', email: 'p@x.com', memberships: [] }).success).toBe(
      false,
    );
  });

  it('edição aceita nome e/ou e-mail, ao menos um', () => {
    expect(UpdateUserRequestSchema.safeParse({}).success).toBe(false);
    expect(UpdateUserRequestSchema.parse({ email: ' Nova@Exemplo.com ' })).toEqual({ email: 'nova@exemplo.com' });
    expect(UpdateUserRequestSchema.parse({ name: 'Ana Souza' })).toEqual({ name: 'Ana Souza' });
  });
});

describe('Permissões e papéis', () => {
  it('catálogo sem códigos repetidos e com as permissões novas do M01', () => {
    expect(new Set(PERMISSION_CODES).size).toBe(PERMISSION_CATALOG.length);
    expect(PERMISSION_CODES).toContain('admin.roles.manage');
    expect(PERMISSION_CODES).toContain('admin.audit.read');
  });

  it('networkOnly: só as permissões que agem sobre o tenant inteiro', () => {
    expect([...NETWORK_ONLY_PERMISSION_CODES].sort()).toEqual([
      // Contábil (0.75.0, ADR-0056): a DRE, o plano de contas e o fechamento são da rede inteira.
      'accounting.close',
      'accounting.manage',
      'accounting.read',
      'admin.audit.read',
      // M15 (0.30.1, ADR-0027): a exportação completa é da rede inteira.
      'admin.data.export',
      // 0.34.0 (ADR-0033): a importação de planilhas cadastra na rede inteira.
      'admin.data.import',
      'admin.roles.manage',
      'admin.settings.manage',
      'admin.units.manage',
      // M08 (0.8.0, Etapa 5): triagem e esquemas de dose valem para a rede inteira.
      'applications.configure',
      // M05 (0.6.0, Etapa 4b): empresas clientes e contratos da rede (decisão 8).
      'companies.manage',
      // M06 (0.5.0): aprovação e configuração do financeiro são da rede (decisão 13).
      'finance.approve',
      // M10c (0.33.0, ADR-0030): o acerto mensal entre CNPJs é da rede.
      'finance.intercompany.close',
      'finance.settings.manage',
      // M13 (0.76.0, ADR-0057): a apuração junta os CNPJs da empresa.
      'fiscal.assessment.manage',
      'fiscal.assessment.read',
      // M13 (0.32.0, ADR-0032): a exportação contábil junta as unidades do CNPJ e os saldos de banco.
      'fiscal.export',
      // M13 (0.11.0, ADR-0015): a configuração fiscal é por CNPJ, na rede.
      'fiscal.settings.manage',
      // M05 (0.5.0): a tabela de preços é da rede (decisão 1).
      'packages.manage',
      'sales.prices.manage',
      // M03/M04 (0.4.0): catálogo, recolhimento e fornecedores valem para a rede inteira.
      'stock.catalog.manage',
      // (0.79.0, ADR-0060) Só o responsável técnico publica a informação clínica.
      'stock.clinical.publish',
      'stock.recall.manage',
      'suppliers.manage',
    ]);
    expect(isNetworkOnlyPermission('admin.users.manage')).toBe(false);
    for (const p of PERMISSION_CATALOG) expect(PermissionSchema.parse(p).networkOnly).toBe(p.networkOnly);
  });

  it('papel de unidade não pode ter permissão só de rede (erro em permissions)', () => {
    const r = CreateRoleRequestSchema.safeParse({
      name: 'Gerente turbinado',
      scope: 'unit',
      permissions: ['admin.users.manage', 'admin.settings.manage'],
    });
    expect(r.success).toBe(false);
    expect(r.error?.issues.map((i) => i.path.join('.'))).toEqual(['permissions']);
    expect(
      CreateRoleRequestSchema.safeParse({ name: 'Admin', scope: 'network', permissions: ['admin.settings.manage'] })
        .success,
    ).toBe(true);
    expect(
      CreateRoleRequestSchema.safeParse({ name: 'Gerente', scope: 'unit', permissions: ['admin.users.manage'] })
        .success,
    ).toBe(true);
  });

  it('rejeita permissões repetidas na criação e na edição', () => {
    const dup = ['dashboard.view', 'dashboard.view'];
    expect(CreateRoleRequestSchema.safeParse({ name: 'Papel', scope: 'unit', permissions: dup }).success).toBe(false);
    expect(UpdateRoleRequestSchema.safeParse({ permissions: dup }).success).toBe(false);
  });
});

describe('Catálogo de erros (Problem.code)', () => {
  const required: ProblemCode[] = [
    'validation_failed',
    'auth.invalid_credentials',
    'auth.account_locked',
    'auth.account_disabled',
    'auth.session_expired',
    'auth.unauthenticated',
    'auth.mfa_invalid',
    'auth.mfa_required',
    'auth.mfa_enrollment_required',
    'auth.password_change_required',
    'auth.password_too_common',
    'auth.password_reused',
    'auth.temporary_password_expired',
    'auth.csrf_failed',
    'auth.rate_limited',
    'access.forbidden',
    'access.unit_not_allowed',
    'access.cannot_manage_target',
    'access.cannot_edit_own_memberships',
    'access.cannot_grant_permission',
    'access.last_admin',
    'access.network_only_permission',
    'organization.cnpj_duplicate',
    'organization.unit_code_duplicate',
    'organization.legal_entity_inactive',
    'identity.email_duplicate',
    'role.name_duplicate',
    'role.in_use',
    'role.system_immutable',
    'resource.not_found',
    'conflict.idempotency',
    'internal_error',
  ];

  it('cobre os códigos decididos, sem repetição, com status e mensagem pt-BR', () => {
    expect(new Set(PROBLEM_CODE_VALUES).size).toBe(PROBLEM_CODES.length);
    for (const code of required) expect(PROBLEM_CODE_VALUES).toContain(code);
    for (const p of PROBLEM_CODES) {
      expect(p.status).toBeGreaterThanOrEqual(400);
      expect(p.status).toBeLessThan(600);
      expect(p.message.length).toBeGreaterThan(5);
    }
  });

  it('Problem.code só aceita códigos do catálogo', () => {
    const base = { type: 'about:blank', title: 'Erro', status: 409 };
    expect(ProblemSchema.safeParse({ ...base, code: 'organization.cnpj_duplicate' }).success).toBe(true);
    expect(ProblemSchema.safeParse({ ...base, code: 'qualquer.coisa' }).success).toBe(false);
  });
});

describe('Queries de lista', () => {
  it('rejeita NUL e caracteres de controle em q, cursor e entityId', () => {
    expect(UserListQuerySchema.safeParse({ q: 'a\u0000b' }).success).toBe(false);
    expect(LegalEntityListQuerySchema.safeParse({ q: `x${ch(0x202e)}` }).success).toBe(false);
    expect(UnitListQuerySchema.safeParse({ q: 'centro%_' }).success).toBe(true);
    expect(CursorQuerySchema.safeParse({ cursor: '\u0000'.repeat(10) }).success).toBe(false);
    expect(CursorQuerySchema.safeParse({ cursor: 'eyJpZCI6MX0_-' }).success).toBe(true);
    // Cursor cifrado com a posição (nome, id): até 2048 caracteres.
    expect(CursorQuerySchema.safeParse({ cursor: 'A'.repeat(2048) }).success).toBe(true);
    expect(CursorQuerySchema.safeParse({ cursor: 'A'.repeat(2049) }).success).toBe(false);
    expect(AuditEventListQuerySchema.safeParse({ entityId: "x'; --\u0000" }).success).toBe(false);
    expect(AuditEventListQuerySchema.safeParse({ entityType: 'tabela_qualquer' }).success).toBe(false);
    expect(AuditEventListQuerySchema.safeParse({ entityType: 'trusted_device' }).success).toBe(true);
  });

  it('limit: converte texto da query string, aplica padrão e limites', () => {
    expect(UserListQuerySchema.parse({ limit: '7' }).limit).toBe(7);
    expect(UserListQuerySchema.parse({}).limit).toBe(25);
    expect(UserListQuerySchema.safeParse({ limit: '101' }).success).toBe(false);
    expect(UserOptionsQuerySchema.parse({}).limit).toBe(20);
    expect(UserOptionsQuerySchema.safeParse({ limit: 51 }).success).toBe(false);
  });

  it('tipo de entrada de limit é number (não unknown)', () => {
    expectTypeOf<CursorQuery['limit']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<LegalEntityListQuery['limit']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<UnitListQuery['limit']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<UserListQuery['limit']>().toEqualTypeOf<number | undefined>();
    expectTypeOf<AuditEventListQuery['limit']>().toEqualTypeOf<number | undefined>();
  });

  it('auditoria: exige from <= to e período de no máximo 366 dias', () => {
    expect(
      messagesOf(AuditEventListQuerySchema.safeParse({ from: '2026-11-02T00:00:00Z', to: '2026-11-01T00:00:00Z' })),
    ).toEqual([{ path: 'to', message: 'A data final deve ser igual ou posterior à inicial' }]);
    expect(
      AuditEventListQuerySchema.safeParse({ from: '2025-01-01T00:00:00Z', to: '2026-01-02T00:00:00Z' }).success,
    ).toBe(true);
    expect(
      AuditEventListQuerySchema.safeParse({ from: '2025-01-01T00:00:00Z', to: '2026-01-03T00:00:01Z' }).success,
    ).toBe(false);
    // Comparação por data, não por texto: '...00.5Z' é depois de '...00Z'.
    expect(
      AuditEventListQuerySchema.safeParse({ from: '2026-11-01T00:00:00Z', to: '2026-11-01T00:00:00.5Z' }).success,
    ).toBe(true);
  });

  it('lookups: unitId opcional e validado', () => {
    expect(AssignableRolesQuerySchema.parse({})).toEqual({});
    expect(AssignableRolesQuerySchema.safeParse({ unitId: 'x' }).success).toBe(false);
  });

  it('lookups em lote (0.2.1): unitIds separados por vírgula, network = rede, UUID em minúsculas', () => {
    const a = '0195F3A0-0000-7000-8000-00000000000A';
    const b = '0195f3a0-0000-7000-8000-00000000000b';
    expect(AssignableRolesByUnitQuerySchema.parse({ unitIds: `network, ${a},${b}` })).toEqual({
      unitIds: ['network', a.toLowerCase(), b],
    });
    expect(AssignableRolesByUnitQuerySchema.parse({ unitIds: 'NETWORK' })).toEqual({ unitIds: ['network'] });
    const many = Array.from(
      { length: ASSIGNABLE_ROLES_BATCH_MAX },
      (_, i) => `0195f3a0-0000-7000-8000-${String(i).padStart(12, '0')}`,
    );
    expect(AssignableRolesByUnitQuerySchema.safeParse({ unitIds: many.join(',') }).success).toBe(true);
    expect(messagesOf(AssignableRolesByUnitQuerySchema.safeParse({ unitIds: ['network', ...many].join(',') }))).toEqual(
      [{ path: 'unitIds', message: `Informe no máximo ${ASSIGNABLE_ROLES_BATCH_MAX} unidades` }],
    );
    for (const input of [{}, { unitIds: '' }, { unitIds: '  ' }]) {
      expect(messagesOf(AssignableRolesByUnitQuerySchema.safeParse(input))).toEqual([
        { path: 'unitIds', message: 'Campo obrigatório' },
      ]);
    }
    expect(messagesOf(AssignableRolesByUnitQuerySchema.safeParse({ unitIds: `${b},${b.toUpperCase()}` }))).toEqual([
      { path: 'unitIds', message: 'Unidade repetida' },
    ]);
    for (const unitIds of ['', ' ', 'x', `${b},`, `${b},,network`, 'rede', `${b};network`, '\u0000']) {
      expect(AssignableRolesByUnitQuerySchema.safeParse({ unitIds }).success, unitIds).toBe(false);
    }
    expect(messagesOf(AssignableRolesByUnitQuerySchema.safeParse({ unitIds: `network,x` }))).toEqual([
      { path: 'unitIds.1', message: 'Informe o id de uma unidade ou network' },
    ]);
    const role = { id: b, name: 'Recepção', scope: 'unit' };
    expect(
      AssignableRolesByUnitSchema.parse({
        items: [
          { unitId: null, roles: [] },
          { unitId: b, roles: [role] },
        ],
      }).items,
    ).toHaveLength(2);
    expect(AssignableRolesByUnitSchema.safeParse({ items: [{ unitId: 'network', roles: [] }] }).success).toBe(false);
  });
});

describe('Auditoria', () => {
  it('evento traz unitName e entityLabel (nulos permitidos) e entityType do catálogo', () => {
    const event = {
      id: '0195f3a0-0000-7000-8000-000000000001',
      occurredAt: '2026-11-06T12:00:00Z',
      action: 'user.email_changed',
      outcome: 'success',
      actor: null,
      unitId: null,
      unitName: null,
      entityType: 'user',
      entityId: '0195f3a0-0000-7000-8000-000000000002',
      entityLabel: 'Ana Souza',
      ipHint: null,
      requestId: null,
      changes: null,
    };
    expect(AuditEventSchema.safeParse(event).success).toBe(true);
    expect(AuditEventSchema.safeParse({ ...event, entityType: 'outra' }).success).toBe(false);
    const { entityLabel: _omit, ...withoutLabel } = event;
    expect(AuditEventSchema.safeParse(withoutLabel).success).toBe(false);
  });
});

describe('Configurações de segurança', () => {
  it('padrões de segurança decididos pelo proprietário', () => {
    expect(SecuritySettingsSchema.parse(DEFAULT_SECURITY_SETTINGS)).toEqual({
      sessionIdleMinutes: 30,
      sessionMaxHours: 12,
      mfaReauthIdleHours: 4,
      // 0.3.0 (M02, decisões 7 e 8)
      mfaRequiredForAll: false,
      patientSearchesPerHour: 300,
      patientIdentifierMissesPerDay: 30,
      patientViewsPerDay: 300,
      identifierRevealsPerHour: 30,
      identifierRevealsPerDay: 100,
      // 0.39.0 (ADR-0037)
      documentAiReadsPerMonth: 300,
    });
  });

  it('inatividade não pode passar da duração máxima da sessão', () => {
    const bad = { ...DEFAULT_SECURITY_SETTINGS, sessionIdleMinutes: 240, sessionMaxHours: 1 };
    expect(messagesOf(SecuritySettingsSchema.safeParse(bad))).toEqual([
      { path: 'sessionIdleMinutes', message: 'A inatividade não pode passar da duração máxima da sessão' },
    ]);
    expect(UpdateSecuritySettingsRequestSchema.safeParse({ sessionIdleMinutes: 240, sessionMaxHours: 1 }).success).toBe(
      false,
    );
    expect(UpdateSecuritySettingsRequestSchema.safeParse({ sessionMaxHours: 1 }).success).toBe(true);
    expect(UpdateSecuritySettingsRequestSchema.safeParse({ mfaReauthIdleHours: 0 }).success).toBe(false);
    expect(UpdateSecuritySettingsRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('OpenAPI (Standard JSON Schema)', () => {
  const schemas: [string, z.ZodType][] = [];
  for (const [name, value] of Object.entries(contracts) as [string, unknown][]) {
    if (name.endsWith('Schema') && value instanceof z.ZodType) schemas.push([name, value]);
  }

  it('todos os esquemas exportados convertem nos modos input e output', () => {
    expect(schemas.length).toBeGreaterThan(60);
    for (const [name, schema] of schemas) {
      expect(() => z.toJSONSchema(schema, { io: 'input', target: 'openapi-3.0' }), `${name} input`).not.toThrow();
      expect(() => z.toJSONSchema(schema, { io: 'output', target: 'openapi-3.0' }), `${name} output`).not.toThrow();
    }
  });

  it('esquemas de query não têm id (o Nest só expande objeto inline)', () => {
    for (const [name, schema] of schemas) {
      if (!name.endsWith('QuerySchema')) continue;
      expect(z.globalRegistry.get(schema)?.id, name).toBeUndefined();
      expect(z.toJSONSchema(schema, { io: 'input', target: 'openapi-3.0' }).type, name).toBe('object');
    }
  });

  it('padrões de entrada refletem a validação real', () => {
    const input = (s: z.ZodType) =>
      z.toJSONSchema(s, { io: 'input', target: 'openapi-3.0' }) as Record<string, unknown>;
    expect(input(EmailSchema).format).toBe('email');
    expect(new RegExp(String(input(RecoveryCodeSchema).pattern)).test('abcde12345')).toBe(true);
    expect(new RegExp(String(input(TotpCodeSchema).pattern)).test('123 456')).toBe(true);
    expect(new RegExp(String(input(CnpjSchema).pattern)).test('12.abc.345/01de-35')).toBe(true);
    expect(new RegExp(String(input(CreateUnitRequestSchema.shape.code).pattern)).test('mcz-01')).toBe(true);
  });
});

describe('Revisão final de segurança do M01 (0.2.2)', () => {
  it('cadastro do MFA aceita corpo vazio ou a senha atual (S2)', () => {
    expect(contracts.MfaEnrollRequestSchema.parse({})).toEqual({});
    expect(contracts.MfaEnrollRequestSchema.parse({ currentPassword: 'x' })).toEqual({ currentPassword: 'x' });
    const empty = contracts.MfaEnrollRequestSchema.safeParse({ currentPassword: '' });
    expect(empty.success).toBe(false);
    expect(empty.error?.issues[0]?.path).toEqual(['currentPassword']);
    expect(contracts.MfaEnrollRequestSchema.safeParse({ currentPassword: 'x'.repeat(257) }).success).toBe(false);
  });

  it('códigos novos: confirmação de senha (403, campo currentPassword) e MFA bloqueado (423)', () => {
    const confirmation = contracts.problemCodeInfo('auth.password_confirmation_required');
    expect(confirmation).toMatchObject({ status: 403, field: 'currentPassword' });
    expect(contracts.problemCodeInfo('auth.mfa_locked').status).toBe(423);
  });

  it('auditoria: senha conferida com passo pendente e MFA bloqueado, com rótulos (S5, S8)', () => {
    for (const action of ['auth.password_verified', 'auth.mfa_locked'] as const) {
      expect(contracts.AuditActionSchema.parse(action)).toBe(action);
      expect(contracts.AUDIT_ACTION_LABELS[action].length).toBeGreaterThan(5);
    }
  });

  it('sessões de Meu perfil trazem o passo pendente (sessão aguardando MFA, S5)', () => {
    const base = {
      id: '50000000-0000-4000-8000-000000000001',
      current: false,
      createdAt: '2026-11-11T10:00:00.000Z',
      lastSeenAt: '2026-11-11T10:00:00.000Z',
      expiresAt: '2026-11-11T10:15:00.000Z',
      ipHint: '203.0.x.x',
      userAgent: null,
    };
    expect(contracts.SessionSummarySchema.parse({ ...base, pendingStep: 'mfa_required' }).pendingStep).toBe(
      'mfa_required',
    );
    expect(contracts.SessionSummarySchema.parse({ ...base, pendingStep: null }).pendingStep).toBeNull();
    expect(contracts.SessionSummarySchema.safeParse({ ...base, pendingStep: 'authenticated' }).success).toBe(false);
    expect(contracts.SessionSummarySchema.safeParse(base).success).toBe(false);
  });
});
