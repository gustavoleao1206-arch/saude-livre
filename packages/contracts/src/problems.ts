import { z } from 'zod';

/**
 * Catálogo de códigos de erro (`Problem.code`) — fonte única para a API (filtro global
 * RFC 9457) e para o web (mocks e tratamento de erro nas telas).
 *
 * - `status`: status HTTP que a API usa para o código.
 * - `message`: texto pt-BR pronto para o usuário final. A API devolve esse texto em `title`;
 *   o web pode exibi-lo diretamente ou trocá-lo por um texto específico da tela.
 * - `field`: quando o erro pertence a um campo, a API também preenche
 *   `errors: [{ path: field, message }]` para o formulário marcar o campo certo.
 *
 * Regras que valem para todos os códigos de autenticação:
 * - nada pode revelar se um e-mail existe: `auth.invalid_credentials` é a resposta para e-mail
 *   inexistente E para senha errada; o bloqueio (`auth.account_locked`) é contado pelo e-mail
 *   informado × origem (IP ou dispositivo confiável), exista ou não a conta (0.2.2);
 *   `auth.account_disabled` e `auth.temporary_password_expired` só saem DEPOIS de a senha conferir;
 * - o web só redireciona para o login em `auth.unauthenticated` e `auth.session_expired`
 *   (não em qualquer 401).
 *
 * Fallbacks: erro não mapeado sai como `internal_error` (500, sem detalhes internos) e rota ou
 * registro inexistente — inclusive de outro tenant ou de unidade sem acesso — como
 * `resource.not_found` (404).
 */
export const PROBLEM_CODES = [
  // ------------------------------------------------------------------ genéricos
  {
    code: 'validation_failed',
    status: 400,
    message: 'Alguns campos estão inválidos. Confira os campos destacados.',
  },
  { code: 'resource.not_found', status: 404, message: 'Registro não encontrado.' },
  {
    code: 'conflict.idempotency',
    status: 409,
    message: 'Esta solicitação já foi enviada com outros dados. Recarregue a página e tente de novo.',
  },
  { code: 'internal_error', status: 500, message: 'Ocorreu um erro inesperado. Tente novamente em instantes.' },

  // ------------------------------------------------------------------ autenticação
  { code: 'auth.invalid_credentials', status: 401, message: 'E-mail ou senha incorretos.' },
  /** `detail` informa quando a conta libera (ex.: "Tente novamente às 14:35"); também em `retryAfterSeconds`. */
  {
    code: 'auth.account_locked',
    status: 423,
    message: 'Acesso bloqueado temporariamente por excesso de tentativas.',
  },
  {
    code: 'auth.account_disabled',
    status: 403,
    message: 'Este usuário está desativado. Procure o administrador da sua unidade.',
  },
  { code: 'auth.session_expired', status: 401, message: 'Sua sessão expirou. Entre novamente.' },
  { code: 'auth.unauthenticated', status: 401, message: 'Entre com seu e-mail e senha para continuar.' },
  {
    code: 'auth.mfa_invalid',
    status: 401,
    message: 'Código inválido. Confira o aplicativo autenticador e tente de novo.',
    field: 'code',
  },
  { code: 'auth.mfa_required', status: 403, message: 'Informe o código do aplicativo autenticador para continuar.' },
  {
    code: 'auth.mfa_enrollment_required',
    status: 403,
    message: 'Cadastre o aplicativo autenticador para continuar.',
  },
  {
    code: 'auth.mfa_already_enrolled',
    status: 409,
    message: 'O aplicativo autenticador já está cadastrado. Para trocar, peça ao administrador que redefina o MFA.',
  },
  { code: 'auth.password_change_required', status: 403, message: 'Troque a senha provisória para continuar.' },
  {
    code: 'auth.password_too_common',
    status: 422,
    message: 'Essa senha é muito comum. Escolha outra.',
    field: 'newPassword',
  },
  {
    code: 'auth.password_reused',
    status: 422,
    message: 'A nova senha deve ser diferente da senha atual ou provisória.',
    field: 'newPassword',
  },
  {
    code: 'auth.current_password_invalid',
    status: 422,
    message: 'A senha atual não confere.',
    field: 'currentPassword',
  },
  {
    code: 'auth.temporary_password_expired',
    status: 401,
    message: 'A senha provisória expirou. Procure o administrador da sua unidade para gerar outra.',
  },
  {
    code: 'auth.csrf_failed',
    status: 403,
    message: 'Não foi possível confirmar a origem da solicitação. Recarregue a página e tente de novo.',
  },
  /** Também traz `retryAfterSeconds` (e o cabeçalho Retry-After). */
  { code: 'auth.rate_limited', status: 429, message: 'Muitas tentativas. Aguarde um pouco e tente de novo.' },
  /**
   * (0.2.2) A ação exige a senha atual (ex.: `POST /auth/mfa/enroll` numa sessão completa): peça a
   * senha e repita a requisição com `currentPassword`.
   */
  {
    code: 'auth.password_confirmation_required',
    status: 403,
    message: 'Confirme sua senha atual para continuar.',
    field: 'currentPassword',
  },
  /**
   * (0.2.2) Códigos de MFA errados em sequência além do teto: o MFA só volta a ser aceito depois de
   * o administrador redefini-lo (o dispositivo confiável válido continua dispensando o código).
   */
  {
    code: 'auth.mfa_locked',
    status: 423,
    message: 'O MFA foi bloqueado por excesso de códigos errados. Procure o administrador para redefini-lo.',
  },

  // ------------------------------------------------------------------ autorização
  { code: 'access.forbidden', status: 403, message: 'Você não tem permissão para esta ação.' },
  { code: 'access.unit_not_allowed', status: 403, message: 'Você não tem acesso a esta unidade.', field: 'unitId' },
  {
    code: 'access.cannot_manage_target',
    status: 403,
    message: 'Você não pode gerenciar este usuário: ele tem acessos além dos seus.',
  },
  {
    code: 'access.cannot_edit_own_memberships',
    status: 403,
    message: 'Você não pode alterar os próprios vínculos. Peça a outro administrador.',
  },
  {
    code: 'access.cannot_grant_permission',
    status: 403,
    message: 'Você não pode conceder um papel com permissões que você não tem nesta unidade.',
    field: 'memberships',
  },
  {
    code: 'access.last_admin',
    status: 409,
    message: 'Não é possível remover o último administrador ativo da rede.',
  },
  {
    code: 'access.network_only_permission',
    status: 422,
    message: 'Papéis de unidade não podem ter permissões que valem só para a rede.',
    field: 'permissions',
  },

  // ------------------------------------------------------------------ organização
  {
    code: 'organization.cnpj_duplicate',
    status: 409,
    message: 'Já existe uma pessoa jurídica com este CNPJ.',
    field: 'cnpj',
  },
  {
    code: 'organization.unit_code_duplicate',
    status: 409,
    message: 'Já existe uma unidade com este código.',
    field: 'code',
  },
  {
    code: 'organization.legal_entity_inactive',
    status: 409,
    message: 'A pessoa jurídica (CNPJ) está desativada. Reative-a antes de continuar.',
    field: 'legalEntityId',
  },

  // ------------------------------------------------------------------ usuários e papéis
  { code: 'identity.email_duplicate', status: 409, message: 'Este e-mail já está em uso.', field: 'email' },
  { code: 'role.name_duplicate', status: 409, message: 'Já existe um papel com este nome.', field: 'name' },
  {
    code: 'role.in_use',
    status: 409,
    message: 'Este papel está atribuído a usuários e não pode ser excluído.',
  },
  {
    code: 'role.system_immutable',
    status: 409,
    message: 'Papéis do sistema não podem ser excluídos nem renomeados.',
  },

  // ------------------------------------------------------------------ genérico (0.3.0)
  /** Trava otimista: o registro mudou depois de lido (`version`). Recarregue e refaça a alteração. */
  {
    code: 'resource.version_conflict',
    status: 409,
    message: 'Este cadastro foi alterado por outra pessoa. Recarregue a página e refaça a alteração.',
    field: 'version',
  },

  // ------------------------------------------------------------------ pacientes (0.3.0)
  /** `existingId` traz o cadastro que já tem o CPF (a tela oferece abri-lo). */
  { code: 'patient.cpf_duplicate', status: 409, message: 'Este CPF já está cadastrado na rede.', field: 'cpf' },
  { code: 'patient.cns_duplicate', status: 409, message: 'Este CNS já está cadastrado na rede.', field: 'cns' },
  {
    code: 'patient.foreign_document_duplicate',
    status: 409,
    message: 'Este documento estrangeiro já está cadastrado na rede.',
    field: 'foreignDocument.number',
  },
  /** `duplicates` traz os candidatos: confirme em `acknowledgedDuplicateIds` para cadastrar mesmo assim. */
  {
    code: 'patient.possible_duplicate',
    status: 409,
    message: 'Esta pessoa pode já estar cadastrada. Confira os cadastros parecidos antes de continuar.',
  },
  {
    code: 'patient.guardian_required',
    status: 422,
    message: 'Menor de 18 anos precisa de pelo menos um responsável legal.',
    field: 'guardians',
  },
  /** Inativo, a própria pessoa, dependente dela, parentesco que não pode ser legal ou mais de 4. */
  { code: 'patient.guardian_invalid', status: 422, message: 'Este responsável não pode ser vinculado.' },
  {
    code: 'patient.last_legal_guardian',
    status: 409,
    message: 'Esta ação deixaria um menor sem responsável legal. Vincule outro responsável legal antes.',
  },
  {
    code: 'patient.inactive',
    status: 409,
    message: 'Este cadastro está inativo. Reative-o antes de alterar (a revogação de consentimento é sempre aceita).',
  },
  {
    code: 'patient.invalid_duplicate_target',
    status: 422,
    message: 'Escolha um cadastro correto ativo, diferente deste e que não esteja marcado como duplicado.',
    field: 'duplicateOfId',
  },
  /** Limite de uso por usuário (buscas, cadastros abertos, "mostrar completo"); `retryAfterSeconds`. */
  {
    code: 'patient.usage_limit_reached',
    status: 429,
    message: 'Você atingiu o limite de consultas a cadastros. Tente de novo mais tarde ou fale com o administrador.',
  },

  // ------------------------------------------------------------------ consentimentos (0.3.0)
  {
    code: 'consent.guardian_required',
    status: 422,
    message: 'Para menor de 18 anos, quem autoriza é um responsável legal ativo.',
    field: 'givenByGuardianId',
  },
  {
    code: 'consent.term_invalid',
    status: 422,
    message: 'Escolha uma versão publicada do termo desta finalidade.',
    field: 'termId',
  },
] as const satisfies readonly { code: string; status: number; message: string; field?: string }[];

export type ProblemCodeEntry = (typeof PROBLEM_CODES)[number];
export type ProblemCode = ProblemCodeEntry['code'];

export const PROBLEM_CODE_VALUES = PROBLEM_CODES.map((p) => p.code) as unknown as readonly [
  ProblemCode,
  ...ProblemCode[],
];

export const ProblemCodeSchema = z.enum(PROBLEM_CODE_VALUES);

const BY_CODE = new Map<string, ProblemCodeEntry>(PROBLEM_CODES.map((p) => [p.code, p]));

/** Entrada do catálogo para um código (status e mensagem padrão). */
export const problemCodeInfo = (code: ProblemCode): ProblemCodeEntry => BY_CODE.get(code) as ProblemCodeEntry;
