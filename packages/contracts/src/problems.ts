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
 * - o web só redireciona para o login em `auth.unauthenticated`, `auth.session_expired` e (0.37.0)
 *   `auth.tenant_suspended` (a rede suspensa encerra as sessões; o login mostra o aviso), não em qualquer 401.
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
  // M15a (0.30.0): a rede suspensa pela plataforma (comando no servidor).
  {
    code: 'auth.tenant_suspended',
    status: 403,
    message: 'Esta rede está suspensa. Fale com a equipe responsável pelo sistema.',
  },
  { code: 'auth.session_expired', status: 401, message: 'Sua sessão expirou. Entre novamente.' },
  { code: 'auth.unauthenticated', status: 401, message: 'Entre com seu e-mail e senha para continuar.' },
  // M15b (0.30.2, ADR-0028): a escolha da rede depois da senha vale 2 minutos, no mesmo navegador.
  {
    code: 'auth.login_choice_expired',
    status: 401,
    message: 'A escolha da rede expirou. Entre de novo com seu e-mail e senha.',
  },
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
  /**
   * (0.36.0, ADR-0035) O link da redefinição de senha não vale: desconhecido, vencido (30 min), já usado, substituído
   * por um pedido mais novo ou de conta desativada. Um só código, sem dizer qual.
   */
  { code: 'auth.password_reset_invalid', status: 400, message: 'Link inválido ou vencido. Peça outro.' },
  /** (0.36.0, ADR-0035) O envio de e-mail está desligado no servidor: quem esqueceu a senha procura o administrador. */
  {
    code: 'auth.password_reset_unavailable',
    status: 503,
    message: 'A redefinição por e-mail não está disponível. Procure o administrador da sua unidade.',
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
    code: 'organization.unit_cnes_duplicate',
    status: 409,
    message: 'Este CNES já está em outra unidade ativa da rede. Confira o número.',
    field: 'cnes',
  },
  {
    code: 'organization.legal_entity_inactive',
    status: 409,
    message: 'A pessoa jurídica (CNPJ) está desativada. Reative-a antes de continuar.',
    field: 'legalEntityId',
  },

  // ------------------------------------------------------------------ usuários e papéis
  // M15b (0.30.2, ADR-0028): o e-mail é único POR REDE; outra rede pode ter o mesmo.
  {
    code: 'identity.email_duplicate',
    status: 409,
    message: 'Já existe um usuário com este e-mail nesta rede.',
    field: 'email',
  },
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
  /** ADR-0040: o número de menores a ligar mudou desde a prévia (`expectedLinkable`). Nada foi ligado. */
  {
    code: 'patient.mother_links_changed',
    status: 409,
    message: 'Os números mudaram desde a prévia. Confira a prévia nova antes de ligar.',
  },
  /** ADR-0069: o número de cadastros a preencher mudou desde a prévia (`expectedFillable`). Nada foi gravado. */
  {
    code: 'patient.sex_backfill_changed',
    status: 409,
    message: 'Os números mudaram desde a prévia. Confira a prévia nova antes de preencher.',
  },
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
  // ------------------------------------------------------------------ cartão CNPJ (0.21.0, ADR-0022)
  {
    code: 'legal_entity.receita_unavailable',
    status: 503,
    message: 'A consulta à Receita está indisponível agora. O cadastro não mudou; tente de novo em instantes.',
  },
  {
    code: 'legal_entity.receita_not_found',
    status: 422,
    message: 'A Receita não encontrou este CNPJ.',
  },
  /** (0.39.0, ADR-0037) Buscas de fornecedor pelo CNPJ por pessoa em uma hora (`SUPPLIER_CNPJ_LOOKUPS_PER_HOUR`); `retryAfterSeconds`. */
  {
    code: 'supplier.cnpj_lookup_limit_reached',
    status: 429,
    message: 'Você atingiu o limite de buscas de CNPJ desta hora. Tente de novo mais tarde ou digite os dados.',
  },
  // ------------------------------------------------------------------ consulta do CEP (0.41.0, ADR-0039)
  {
    code: 'address.cep_not_found',
    status: 422,
    message: 'CEP não encontrado. Confira o número ou preencha o endereço à mão.',
  },
  {
    code: 'address.cep_lookup_unavailable',
    status: 503,
    message: 'A consulta do CEP não respondeu agora. Preencha o endereço à mão.',
  },
  /** Consultas de CEP por pessoa em uma hora (`CEP_LOOKUPS_PER_HOUR`); `retryAfterSeconds`. */
  {
    code: 'address.cep_lookup_limit_reached',
    status: 429,
    message: 'Você atingiu o limite de consultas de CEP desta hora. Preencha o endereço à mão.',
  },
  /** (0.20.0, M12) Exportações de relatório por pessoa em uma hora (`REPORT_EXPORTS_PER_HOUR`); `retryAfterSeconds`. */
  {
    code: 'report.export_limit_reached',
    status: 429,
    message: 'Você atingiu o limite de exportações de relatórios desta hora. Tente de novo mais tarde.',
  },
  // ------------------------------------------------------------------ aplicações (0.8.0, ADR-0013)
  {
    code: 'application.entitlement_unavailable',
    status: 409,
    message: 'Esta dose não está disponível para aplicar: já foi aplicada, foi cancelada ou é de outra unidade.',
    field: 'entitlementId',
  },
  {
    code: 'application.lot_unavailable',
    status: 422,
    message: 'Lote indisponível: vencido, bloqueado, sem dose ou de outra vacina. Escolha outro lote.',
    field: 'lotId',
  },
  {
    code: 'application.screening_outdated',
    status: 409,
    message: 'As perguntas da triagem mudaram. Abra a aplicação de novo e responda a triagem atual.',
  },
  {
    code: 'application.screening_blocked',
    status: 422,
    message: 'Uma resposta da triagem impede a aplicação agora. Procure o responsável técnico.',
    field: 'screening',
  },
  {
    code: 'application.registry_required',
    status: 422,
    message: 'Cadastre o seu registro profissional (por exemplo, o COREN) antes de aplicar.',
  },
  {
    code: 'application.guardian_required',
    status: 422,
    message: 'Informe o responsável presente: a pessoa é menor de idade.',
    field: 'guardianId',
  },
  {
    code: 'application.self_reversal',
    status: 403,
    message: 'Quem registrou a aplicação não a estorna. Peça a outra pessoa.',
  },
  {
    code: 'application.already_reversed',
    status: 409,
    message: 'Esta aplicação já foi estornada.',
  },
  /** (0.90.0, ADR-0068) Central de Vacinação: hora anterior, correção do registro, previsão e reação. */
  {
    code: 'application.backdate_not_allowed',
    status: 403,
    message: 'Registrar uma dose com hora anterior é da gerência. Peça a quem pode corrigir registros.',
    field: 'appliedAt',
  },
  {
    code: 'application.nothing_to_rectify',
    status: 422,
    message: 'Nada mudou. Corrija ao menos um dado do registro.',
  },
  {
    code: 'application.rectification_lot_unavailable',
    status: 422,
    message:
      'Este lote não pode ser o da correção: sem saldo, bloqueado, em recolhimento ou vencido no dia da aplicação.',
    field: 'lotId',
  },
  {
    code: 'forecast.changed',
    status: 409,
    message: 'Outra pessoa já mudou o retorno desta dose. Confira a data atual antes de gravar.',
  },
  {
    code: 'forecast.other_unit',
    status: 403,
    message: 'Este retorno foi marcado por outra unidade. Só quem aplica vacinas nela pode trocar a data.',
  },
  {
    code: 'forecast.rules_not_approved',
    status: 422,
    message: 'As regras do calendário ainda não foram aprovadas pelo responsável técnico. Deixe para revisão.',
  },
  {
    code: 'reaction.changed',
    status: 409,
    message: 'Outra pessoa já anotou neste caso. Leia a anotação nova antes de gravar.',
  },
  /** (0.97.0, ADR-0074) O registro da dose dentro de um atendimento. */
  {
    code: 'attendance.not_in_service',
    status: 409,
    message: 'Este atendimento não está em andamento. Volte à fila e confira a situação dele.',
  },
  {
    code: 'attendance.taken',
    status: 409,
    message: 'Outra pessoa está com este atendimento. Assuma o atendimento antes de registrar a dose.',
  },
  {
    code: 'attendance.mismatch',
    status: 422,
    message:
      'Esta dose não é da pessoa deste atendimento, ou é de outra unidade. Confira o paciente antes de continuar.',
    field: 'appointmentId',
  },
  /** (0.10.0, ADR-0014) Dose de outro local já anulada. */
  {
    code: 'external_dose.already_voided',
    status: 409,
    message: 'Esta dose já foi anulada.',
  },
  /** (0.11.0, ADR-0015) Fiscal. */
  {
    code: 'fiscal.not_configured',
    status: 422,
    message: 'A emissão de notas não está ligada para o CNPJ desta venda.',
  },
  {
    code: 'fiscal.sale_not_paid',
    status: 422,
    message: 'A nota só é emitida para venda paga.',
    field: 'saleId',
  },
  {
    code: 'fiscal.document_exists',
    status: 409,
    message: 'Esta venda já tem nota fiscal válida ou na fila.',
  },
  {
    code: 'fiscal.invalid_status',
    status: 409,
    message: 'A situação da nota não permite esta ação.',
  },
  {
    code: 'fiscal.provider_unavailable',
    status: 503,
    message: 'O emissor de notas está indisponível agora. Tente de novo mais tarde.',
  },
  /** (0.15.0, ADR-0020) Certificado A1. */
  {
    code: 'fiscal.certificate_invalid',
    status: 422,
    message: 'Não foi possível abrir o certificado: confira o arquivo .pfx e a senha.',
    field: 'password',
  },
  {
    code: 'fiscal.certificate_expired',
    status: 422,
    message: 'Este certificado está fora da validade.',
    field: 'pfxBase64',
  },
  {
    code: 'fiscal.certificate_without_cnpj',
    status: 422,
    message: 'Este certificado não traz o CNPJ do padrão ICP-Brasil (e-CNPJ A1).',
    field: 'pfxBase64',
  },
  {
    code: 'fiscal.certificate_cnpj_mismatch',
    status: 422,
    message: 'O CNPJ do certificado não é desta empresa nem de uma filial dela.',
    field: 'pfxBase64',
  },
  /** (0.24.0, ADR-0020) Emissor nacional por CNPJ. */
  {
    code: 'fiscal.national_certificate_required',
    status: 422,
    message: 'Envie o certificado A1 desta empresa antes de ligar o emissor nacional.',
    field: 'national.environment',
  },
  /** (0.62.0, ADR-0050) Busca das notas no Ambiente Nacional. */
  {
    code: 'fiscal.distribution_certificate_required',
    status: 422,
    message: 'Envie um certificado A1 válido desta empresa antes de ligar a busca das notas.',
    field: 'enabled',
  },
  {
    code: 'fiscal.distribution_disabled',
    status: 409,
    message: 'A busca das notas está desligada nesta empresa. Ligue a busca primeiro.',
  },
  // (0.68.0, ADR-0054) Notas de entrada em XML.
  {
    code: 'fiscal.nfe_file_invalid',
    status: 422,
    message: 'O arquivo não é o XML de uma NF-e. Envie o arquivo original recebido do emitente.',
  },
  {
    code: 'fiscal.nfe_not_authorized',
    status: 422,
    message: 'O XML não traz a autorização da SEFAZ. Peça ao emitente o XML autorizado da nota.',
  },
  {
    code: 'fiscal.nfe_other_recipient',
    status: 422,
    message: 'Esta nota não é do CNPJ da unidade escolhida. Confira o destinatário da nota e a unidade.',
  },
  {
    code: 'fiscal.nfe_key_conflict',
    status: 409,
    message: 'Já existe outro arquivo guardado com a chave desta nota. Confira qual é o original.',
  },
  {
    code: 'fiscal.nfe_blind',
    status: 409,
    message: 'A nota fica disponível depois da contagem no destino.',
  },
  // (0.72.0, ADR-0054 §13) A nota recebida que vira conta a pagar.
  {
    code: 'fiscal.note_payable_exists',
    status: 409,
    message: 'Esta nota já tem conta a pagar. Abra a conta para conferir.',
  },
  {
    code: 'fiscal.note_not_payable',
    status: 422,
    message: 'Esta nota não gera conta a pagar.',
  },
  // (0.73.0, ADR-0054 §14) Os créditos de CBS e IBS.
  {
    code: 'fiscal.credit_state',
    status: 409,
    message: 'A situação deste crédito não permite essa ação. Atualize a tela.',
  },
  {
    code: 'fiscal.credit_loss_changed',
    status: 409,
    message: 'Esta perda já foi decidida ou o valor do estorno mudou. Atualize a lista.',
  },
  // (0.76.0, ADR-0057) A apuração de CBS e IBS e as retenções.
  {
    code: 'fiscal.assessment_month_closed',
    status: 409,
    message: 'A apuração deste mês já foi fechada. Escolha um mês aberto ou reabra o mês.',
  },
  {
    code: 'fiscal.assessment_blocked',
    status: 409,
    message: 'A apuração tem pendências que impedem o fechamento. Atualize a tela e resolva o que falta.',
  },
  {
    code: 'fiscal.assessment_changed',
    status: 409,
    message: 'O saldo ou os avisos mudaram desde que você abriu a tela. Confira de novo antes de fechar.',
  },
  {
    code: 'fiscal.assessment_not_last',
    status: 409,
    message: 'Só o último mês fechado pode ser reaberto.',
  },
  {
    code: 'fiscal.assessment_title_partial',
    status: 409,
    message: 'A conta da apuração deste mês foi paga em parte. Termine ou estorne a baixa e tente de novo.',
  },
  {
    code: 'finance.withholding_exceeds',
    status: 409,
    message: 'A retenção passa do que foi previsto e aprovado nesta conta.',
  },
  // (0.75.0, ADR-0056) Contábil.
  {
    code: 'accounting.month_closed',
    status: 409,
    message: 'O Contábil já fechou este mês. Reabra o mês antes de fazer a mudança.',
  },
  {
    code: 'accounting.closing_blocked',
    status: 409,
    message: 'O mês tem pendências que impedem o fechamento. Atualize a tela e resolva o que falta.',
  },
  {
    code: 'accounting.closing_changed',
    status: 409,
    message: 'Os avisos do fechamento mudaram. Confira a lista e confirme de novo.',
  },
  {
    code: 'accounting.closing_not_last',
    status: 409,
    message: 'Só o último mês fechado pode ser reaberto.',
  },
  {
    code: 'accounting.code_taken',
    status: 409,
    message: 'Já existe uma conta com este código.',
    field: 'code',
  },
  {
    code: 'accounting.account_in_use',
    status: 409,
    message: 'Esta conta é usada pelos lançamentos automáticos ou por um vínculo. Troque o vínculo antes de inativar.',
  },
  {
    code: 'accounting.cost_center_in_use',
    status: 409,
    message: 'Este centro de custo é de uma unidade ou está num vínculo. Troque o vínculo antes de inativar.',
  },
  {
    code: 'accounting.name_taken',
    status: 409,
    message: 'Já existe um centro de custo com este nome.',
    field: 'name',
  },
  {
    code: 'accounting.document_present',
    status: 409,
    message: 'Esta conta já tem documento ou já foi dispensada. Atualize a lista.',
  },
  {
    code: 'accounting.loss_documents_missing',
    status: 409,
    message:
      'Anexe o laudo da autoridade sanitária e a prova da inutilização ao descarte antes de marcar como dedutível.',
  },
  // (0.77.0, ADR-0058) Imobilizado.
  {
    code: 'accounting.asset_purchase_exceeded',
    status: 409,
    message: 'A soma dos bens passa do valor da compra. Confira o custo e os bens já cadastrados nela.',
  },
  {
    code: 'accounting.asset_equipment_taken',
    status: 409,
    message: 'Este equipamento da cadeia de frio já está ligado a outro bem.',
  },
  {
    code: 'accounting.asset_invalid_transition',
    status: 409,
    message: 'O bem já foi baixado ou excluído. Atualize a tela.',
  },
  {
    code: 'accounting.export_too_large',
    status: 422,
    message: 'O diário deste mês é grande demais para um arquivo só. Exporte por CNPJ.',
  },
  {
    code: 'fiscal.national_production_locked',
    status: 422,
    message: 'A produção do emissor nacional ainda não foi liberada. Use a Produção Restrita até a homologação.',
    field: 'national.environment',
  },
  {
    code: 'fiscal.document_without_xml',
    status: 409,
    message: 'Esta nota não tem XML nem DANFSe: só a nota autorizada pelo emissor nacional tem.',
  },
  {
    code: 'fiscal.cancel_rejected',
    status: 422,
    message: 'O emissor nacional recusou o cancelamento desta nota. Veja o motivo no detalhe.',
  },
  /** (0.32.0, ADR-0032) Exportação contábil: por pessoa em uma hora (`FISCAL_EXPORTS_PER_HOUR`); `retryAfterSeconds`. */
  {
    code: 'fiscal.export_limit_reached',
    status: 429,
    message: 'Você atingiu o limite de exportações contábeis desta hora. Tente de novo mais tarde.',
  },
  /** (0.32.0, ADR-0032) Mais notas no mês do que cabem num pacote (`FISCAL_EXPORT_MAX_DOCUMENTS`). */
  {
    code: 'fiscal.export_too_large',
    status: 422,
    message: 'Este mês tem notas demais para um pacote só. Fale com o suporte para exportar em partes.',
  },
  /** (0.60.0, ADR-0049) Regras do IBS/CBS por vigência e prévia da nota. */
  {
    code: 'fiscal.tax_rule_overlap',
    status: 409,
    message: 'Já há uma regra vigente que cruza este período. Revogue a anterior ou ajuste as datas.',
    field: 'validFrom',
  },
  {
    code: 'fiscal.tax_rule_revoked',
    status: 409,
    message: 'Esta regra já foi revogada.',
  },
  {
    code: 'fiscal.preview_unavailable',
    status: 422,
    message: 'Esta venda ainda não tem prévia de nota: confirme a venda antes.',
    field: 'saleId',
  },
  /** (0.63.0, ADR-0049 etapa 2) Tributos aproximados pela tabela do IBPT. */
  {
    code: 'fiscal.ibpt_token_required',
    status: 422,
    message: 'Cole o token do IBPT antes de ligar a consulta automática.',
    field: 'token',
  },
  {
    code: 'fiscal.ibpt_config_incomplete',
    status: 422,
    message: 'Preencha o código NBS e o município na configuração fiscal deste CNPJ antes de usar a tabela do IBPT.',
  },
  {
    code: 'fiscal.ibpt_token_rejected',
    status: 422,
    message: 'O IBPT recusou o token. Confira se ele é deste CNPJ e cole de novo.',
    field: 'token',
  },
  {
    code: 'fiscal.ibpt_code_not_found',
    status: 422,
    message: 'A tabela do IBPT não tem o código NBS deste CNPJ. Confira o código na configuração fiscal.',
  },
  {
    code: 'fiscal.ibpt_unavailable',
    status: 503,
    message:
      'Não deu para consultar o IBPT agora. A tabela guardada continua valendo até vencer. Tente de novo em alguns minutos.',
  },
  {
    code: 'fiscal.ibpt_file_invalid',
    status: 422,
    message: 'O arquivo não é a tabela do IBPT em CSV. Baixe de novo no site do IBPT e envie sem abrir no Excel.',
  },
  {
    code: 'fiscal.ibpt_file_other_uf',
    status: 422,
    message:
      'O nome do arquivo não é o da tabela do estado deste CNPJ. Baixe a tabela do estado certo e envie sem mudar o nome.',
  },
  {
    code: 'fiscal.ibpt_table_expired',
    status: 422,
    message: 'Esta tabela já venceu. Use a versão vigente do IBPT.',
  },
  {
    code: 'fiscal.ibpt_no_manual_rate',
    status: 409,
    message: 'Não há preenchimento manual em uso neste CNPJ.',
  },
  /** (0.80.0, ADR-0049 §4.11) Teste do XML na Produção Restrita. */
  {
    code: 'fiscal.national_test_certificate',
    status: 422,
    message:
      'Este CNPJ não tem certificado A1 válido. Envie o certificado na aba "Certificado digital" antes de testar.',
  },
  {
    code: 'fiscal.national_test_incomplete',
    status: 422,
    message:
      'Faltam dados na configuração fiscal deste CNPJ para montar a nota de teste. Preencha o que a lista mostra.',
  },
  /** (0.12.0, ADR-0017) CRM, lista de contatos da recepção. */
  {
    code: 'crm.not_in_list',
    status: 409,
    message:
      'Esta pessoa não está mais na lista desta unidade (contato recente, autorização retirada ou nada a oferecer). Atualize a lista.',
  },
  /** (0.23.0, C-23) Anulação do registro: o autor nas primeiras 24 horas; depois, ou de outra pessoa, o Gerente. */
  {
    code: 'crm.void_not_allowed',
    status: 403,
    message: 'Passadas 24 horas, ou num registro de outra pessoa, só o Gerente anula o contato.',
  },
  {
    code: 'crm.channel_not_allowed',
    status: 422,
    message: 'Este canal não está autorizado para esta pessoa.',
    field: 'channel',
  },
  /** (0.14.0, ADR-0016) Pacotes de vacinação: catálogo e termo. */
  { code: 'package.name_duplicate', status: 409, message: 'Já existe um pacote com este nome.', field: 'name' },
  /** (0.14.1) Venda e aplicação do pacote. */
  {
    code: 'package.inactive',
    status: 422,
    message: 'Este pacote está desativado e não entra em venda nova.',
    field: 'items',
  },
  {
    code: 'package.vaccine_without_price',
    status: 422,
    message:
      'Uma vacina do pacote está sem preço avulso nesta unidade. Cadastre o preço dela: a devolução do pacote depende dele.',
    field: 'items',
  },
  {
    code: 'package.term_missing',
    status: 422,
    message: 'Ainda não há termo do pacote publicado. Peça ao administrador para publicá-lo antes de vender.',
    field: 'items',
  },
  {
    code: 'package.swap_other_line',
    status: 422,
    message:
      'A troca no pacote é por uma vacina da mesma linha do cartão. Para outra vacina, cancele a dose e venda a outra à parte.',
    field: 'vaccineId',
  },
  /** (0.19.0) Condições do pacote: prazo de uso (Q2) e unidades autorizadas do mesmo CNPJ (Q1). */
  {
    code: 'package.expired',
    status: 422,
    message:
      'O prazo de uso deste pacote venceu. A dose não é mais aplicada nem agendada; o valor volta pelo cancelamento.',
  },
  {
    code: 'package.unit_not_allowed',
    status: 422,
    message:
      'Este pacote não pode ser usado nesta unidade. Ele vale na unidade da venda e nas autorizadas do mesmo CNPJ.',
  },
  /** (0.87.0, ADR-0065) A contratação e o termo do pacote. */
  {
    code: 'package_term.locked',
    status: 409,
    message:
      'O termo deste pacote já foi enviado ou assinado. Cancele o envio antes de mudar quem contrata ou quem assina.',
  },
  {
    code: 'package_term.changed',
    status: 409,
    message: 'Algum dado do termo mudou depois da sua conferência. Confira a prévia atualizada antes de enviar.',
  },
  {
    code: 'package_term.incomplete',
    status: 422,
    message: 'Ainda faltam dados para enviar o termo. Resolva as pendências indicadas.',
  },
  {
    code: 'package_term.signature_unavailable',
    status: 409,
    message: 'O envio para assinatura eletrônica ainda não está ligado. Use a impressão enquanto isso.',
  },
  {
    code: 'package_term.not_cancellable',
    status: 409,
    message: 'Só o envio que ainda aguarda assinaturas pode ser cancelado. O termo assinado é preservado.',
  },
  /** (0.88.0, ADR-0066) Envio ao DATASUS: as decisões e a configuração de cada unidade. */
  {
    code: 'official_record.not_allowed',
    status: 409,
    message: 'A situação deste envio mudou. Atualize a tela e confira antes de continuar.',
  },
  {
    code: 'official_record.already_replaced',
    status: 409,
    message: 'A RNDS aceita uma retificação por registro, e esta dose já foi retificada.',
  },
  {
    code: 'official_record.nothing_to_replace',
    status: 422,
    message: 'Nada mudou desde o registro aceito pela RNDS. Corrija o cadastro antes de retificar.',
  },
  {
    code: 'official_record.incomplete',
    status: 422,
    message: 'Ainda falta um dado obrigatório. Complete o cadastro indicado e tente de novo.',
  },
  {
    code: 'official_record.channel_not_ready',
    status: 409,
    message: 'A unidade ainda não está pronta para enviar. Resolva as pendências indicadas na configuração.',
  },
  {
    code: 'official_record.start_in_past',
    status: 422,
    message: 'O início do envio não pode ficar no passado. Doses já aplicadas são conferidas uma a uma.',
  },
  {
    code: 'application.official_record_not_retryable',
    status: 409,
    message: 'Só o envio com erro é reprocessado. Os outros seguem na fila ou já foram concluídos.',
  },
  {
    code: 'application.package_not_paid',
    status: 422,
    message: 'A dose do pacote só é aplicada com o pacote pago.',
  },
  /** (0.13.0, ADR-0018) Agendamentos. */
  {
    code: 'appointment.schedule_not_configured',
    status: 422,
    message: 'Esta unidade ainda não tem grade de agendamento. Peça ao gerente para configurá-la.',
    field: 'unitId',
  },
  {
    code: 'appointment.slot_unavailable',
    status: 409,
    message:
      'Este horário não está disponível: a unidade está fechada (domingo, feriado ou fechamento), fora do horário de atendimento ou no passado.',
    field: 'startsAt',
  },
  {
    code: 'appointment.slot_full',
    status: 409,
    message: 'Este horário acabou de ser ocupado. Escolha outro horário livre ou use "Próximo horário disponível".',
    field: 'startsAt',
  },
  {
    code: 'appointment.entitlement_unavailable',
    status: 409,
    message:
      'Esta dose não pode ser agendada: já está em outro agendamento, foi aplicada, cancelada, é de outra pessoa ou de outra unidade.',
    field: 'items',
  },
  {
    code: 'appointment.patient_unavailable',
    status: 422,
    message: 'Só se agenda para pessoa com cadastro ativo.',
    field: 'patientId',
  },
  {
    code: 'appointment.invalid_transition',
    status: 409,
    message: 'A situação deste agendamento não permite esta ação. Atualize a página.',
  },
  /** (0.49.0, ADR-0044) Encaixe, demanda espontânea e fila. */
  {
    code: 'appointment.unit_closed',
    status: 422,
    message: 'A unidade está fechada agora (domingo, feriado, fechamento ou fora do horário). Não há encaixe hoje.',
    field: 'unitId',
  },
  {
    code: 'appointment.no_free_slot_today',
    status: 409,
    message:
      'Não há horário livre hoje. Coloque a pessoa na fila como demanda espontânea ou peça um encaixe extraordinário.',
    field: 'mode',
  },
  {
    code: 'appointment.patient_conflict',
    status: 409,
    message: 'Esta pessoa já tem um atendimento neste horário ou já está na fila de hoje desta unidade.',
    field: 'patientId',
  },
  /** (0.7.0, ADR-0012) Consulta de CPF desligada, fora do ar ou demorada: o cadastro segue à mão. */
  {
    code: 'patient.cpf_lookup_unavailable',
    status: 503,
    message: 'A consulta de CPF está indisponível agora. Preencha os dados à mão.',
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

  // ------------------------------------------------------------------ catálogo e fornecedores (0.4.0)
  { code: 'catalog.name_duplicate', status: 409, message: 'Já existe uma vacina com este nome.', field: 'name' },
  {
    code: 'catalog.gtin_duplicate',
    status: 409,
    message: 'Já existe uma apresentação com este GTIN.',
    field: 'gtin',
  },
  {
    code: 'catalog.product_inactive',
    status: 409,
    message: 'Esta apresentação (ou a vacina dela) está desativada.',
    field: 'productId',
  },
  {
    code: 'catalog.locked_after_use',
    status: 409,
    message:
      'Esta apresentação já foi usada: doses por frasco, frascos por embalagem, validade depois de aberto e faixa de conservação não mudam. Cadastre uma apresentação nova.',
  },
  // (0.79.0, ADR-0060)
  {
    code: 'catalog.image_invalid',
    status: 422,
    message: 'Envie a foto em PNG, JPEG ou WebP, com até 500 KB e lados entre 64 e 4096 pixels.',
    field: 'image',
  },
  {
    code: 'catalog.sheet_open',
    status: 409,
    message: 'Já existe uma revisão em andamento desta ficha. Continue nela ou descarte antes de começar outra.',
  },
  {
    code: 'catalog.sheet_transition',
    status: 409,
    message: 'Esta ficha não está mais nesta etapa. Recarregue para ver a situação atual.',
  },
  {
    code: 'catalog.sheet_incomplete',
    status: 422,
    message: 'Para seguir, a ficha precisa de algum conteúdo, da fonte e da data da fonte.',
  },
  {
    code: 'catalog.registry_required',
    status: 422,
    message:
      'O seu registro profissional (CRM, COREN ou CRF) não está cadastrado. Peça a quem administra os usuários para cadastrá-lo antes de publicar.',
  },
  {
    code: 'supplier.cnpj_duplicate',
    status: 409,
    message: 'Já existe um fornecedor com este CNPJ.',
    field: 'cnpj',
  },
  {
    code: 'supplier.inactive',
    status: 409,
    message: 'Este fornecedor está desativado.',
    field: 'supplierId',
  },

  // ------------------------------------------------------------------ compras (0.4.0)
  {
    code: 'purchase.invalid_transition',
    status: 409,
    message: 'Esta ação não vale para a situação atual do pedido. Recarregue a página.',
  },
  {
    code: 'purchase.self_approval',
    status: 403,
    message: 'Quem criou, editou ou submeteu o pedido não pode aprová-lo.',
  },
  {
    code: 'purchase.over_limit',
    status: 403,
    message: 'O total do pedido passa da sua alçada de aprovação.',
  },
  {
    code: 'purchase.no_limit_configured',
    status: 403,
    message: 'Seu papel não tem alçada de aprovação configurada. Peça ao administrador.',
  },
  {
    code: 'purchase.over_received',
    status: 422,
    message: 'A quantidade passa do saldo a receber do item do pedido.',
  },
  // (0.53.0, ADR-0045 etapa 3) Cotação de compra.
  {
    code: 'purchase_quote.closed',
    status: 409,
    message: 'Esta cotação já gerou os pedidos ou foi cancelada e não muda mais. Recarregue a página.',
  },

  // ------------------------------------------------------------------ estoque (0.4.0)
  {
    code: 'stock.insufficient_available',
    status: 409,
    message: 'Não há doses disponíveis suficientes neste lote.',
    field: 'doses',
  },
  { code: 'stock.lot_expired', status: 409, message: 'Este lote está vencido.' },
  { code: 'stock.lot_blocked', status: 409, message: 'Este lote está bloqueado.' },
  {
    code: 'stock.lot_mismatch',
    status: 422,
    message: 'Este lote já existe na rede com outra validade. Confira a validade ou peça a correção do lote.',
  },
  {
    code: 'stock.short_expiry_unconfirmed',
    status: 422,
    message: 'O lote vence em menos de 30 dias. Confirme o recebimento com validade curta.',
  },
  {
    code: 'stock.conversion_invalid',
    status: 422,
    message: 'A quantidade não corresponde às doses dos lotes. Confira a unidade e as doses por lote.',
  },
  {
    code: 'stock.receipt_duplicate',
    status: 409,
    message: 'Esta nota fiscal já foi recebida.',
    field: 'invoice.accessKey',
  },
  /** (0.81.0, ADR-0061) `existingId` traz a conferência aberta, quando a pessoa pode continuá-la. */
  {
    code: 'stock.receipt_draft_exists',
    status: 409,
    message: 'Esta nota já está em conferência nesta unidade.',
    field: 'form.invoice.accessKey',
  },
  {
    code: 'stock.receipt_draft_limit',
    status: 409,
    message: 'Há conferências demais abertas nesta unidade. Conclua ou descarte alguma antes de começar outra.',
  },
  {
    code: 'stock.receipt_not_reversible',
    status: 409,
    message: 'O recebimento não pode ser estornado: parte das doses já saiu do estoque. Use a devolução ou a perda.',
  },
  {
    code: 'stock.receipt_recipient_mismatch',
    status: 422,
    message: 'O destinatário da nota não é o CNPJ desta unidade.',
    field: 'invoice.recipientCnpj',
  },
  {
    code: 'stock.receipt_issuer_mismatch',
    status: 422,
    message: 'O emitente da nota não é o CNPJ do fornecedor escolhido.',
    field: 'invoice.issuerCnpj',
  },
  // (0.68.0, ADR-0054) Compra na Filial, nota da própria rede e divergência com o XML guardado.
  {
    code: 'stock.receipt_branch_reason_required',
    status: 422,
    message: 'As compras entram pela Matriz. Explique por que esta nota entra na Filial.',
    field: 'branchReason',
  },
  {
    code: 'stock.receipt_own_note',
    status: 422,
    message: 'Esta nota foi emitida por um CNPJ da rede. Receba as doses em Transferências.',
    field: 'invoice.issuerCnpj',
  },
  {
    code: 'stock.receipt_xml_mismatch',
    status: 422,
    message: 'Os dados da nota não conferem com o XML guardado. Confira a data, o total e os itens.',
    field: 'invoice.total',
  },
  {
    code: 'stock.invoice_total_mismatch',
    status: 422,
    message: 'O total da nota não confere com a soma dos itens.',
    field: 'invoice.total',
  },
  {
    code: 'stock.inventory_open',
    status: 409,
    message: 'Já há um inventário aberto ou aguardando aprovação nesta unidade.',
  },
  {
    code: 'stock.daily_check_incomplete',
    status: 422,
    message: 'Conte todos os lotes do dia antes de enviar a conferência.',
  },
  {
    code: 'stock.block_origin_forbidden',
    status: 403,
    message: 'Você não pode liberar este bloqueio: a origem dele exige outra permissão.',
  },
  {
    code: 'stock.self_approval',
    status: 403,
    message: 'Quem pediu (ou contou) não pode aprovar. Peça a outra pessoa com permissão de ajuste.',
  },
  {
    code: 'stock.request_decided',
    status: 409,
    message: 'Este pedido já foi decidido. Recarregue a página.',
  },
  {
    code: 'stock.opening_closed',
    status: 409,
    message:
      'O saldo inicial só vale na implantação da unidade, antes do primeiro movimento. Depois, corrija as diferenças pelo inventário.',
  },
  {
    code: 'stock.lot_recalled',
    status: 409,
    message:
      'Este lote está em recolhimento: as doses continuam bloqueadas até o recolhimento ser encerrado. O descarte continua permitido.',
  },
  // M10b (0.27.0): dose avulsa em outra unidade do mesmo CNPJ (decisão M10-2).
  {
    code: 'dose.other_entity',
    status: 409,
    message:
      'Esta dose foi vendida por outra empresa (CNPJ) da rede. Agende e aplique numa unidade do mesmo CNPJ da venda.',
  },
  // M10a (0.27.0, ADR-0024): transferência entre unidades.
  {
    code: 'stock.transfer_same_unit',
    status: 422,
    message: 'Escolha uma unidade de destino diferente da origem.',
    field: 'toUnitId',
  },
  {
    code: 'stock.transfer_state',
    status: 409,
    message: 'Esta transferência mudou de situação. Recarregue a página.',
  },
  {
    code: 'stock.transfer_temperature',
    status: 422,
    message: 'A caixa térmica precisa estar entre 2 °C e 8 °C para sair. Ajuste a caixa antes de enviar.',
    field: 'temperature',
  },
  {
    code: 'stock.transfer_nfe_required',
    status: 422,
    message: 'Entre unidades de CNPJs diferentes, informe a chave da NF-e de transferência (44 posições).',
    field: 'nfeKey',
  },
  // M10c (0.33.0, ADR-0030): a chave da NF-e de transferência e a chave da rede.
  {
    code: 'stock.transfer_nfe_issuer_mismatch',
    status: 422,
    message: 'A chave da NF-e de transferência não é do CNPJ da unidade de origem. Confira a nota emitida pela origem.',
    field: 'nfeKey',
  },
  {
    code: 'stock.transfer_nfe_duplicate',
    status: 409,
    message: 'Esta chave de NF-e já foi usada em outra transferência.',
    field: 'nfeKey',
  },
  {
    code: 'stock.transfer_other_entity',
    status: 409,
    message:
      'A transferência entre CNPJs diferentes da rede está desligada. O Administrador liga depois da palavra do contador.',
  },
  // (0.68.0, ADR-0054) Entre Matriz e Filial, a nota é conferida pelo XML.
  {
    code: 'stock.transfer_nfe_xml_required',
    status: 422,
    message: 'Envie o XML da NF-e de transferência. Entre Matriz e Filial, as doses só saem com a nota conferida.',
    field: 'nfeKey',
  },
  {
    code: 'stock.transfer_nfe_mismatch',
    status: 422,
    message: 'A NF-e de transferência não confere com o envio. Corrija os lotes e as doses ou peça o ajuste da nota.',
  },
  {
    code: 'stock.transfer_consumables_other_company',
    status: 422,
    message: 'Insumo só é transferido entre unidades da mesma empresa.',
    field: 'consumables',
  },
  {
    code: 'stock.transfer_issue_resolved',
    status: 409,
    message: 'Esta pendência fiscal já foi encerrada. Recarregue a página.',
  },
  {
    code: 'stock.transfer_lot_short_expiry',
    status: 422,
    message: 'Um dos lotes vence em menos de 2 dias e não pode ser transferido.',
    field: 'lines',
  },
  {
    code: 'stock.transfer_counts_incomplete',
    status: 422,
    message: 'Conte todos os lotes da transferência (zero, se o lote não chegou).',
    field: 'counts',
  },
  {
    code: 'stock.transfer_count_above_sent',
    status: 422,
    message: 'A contagem de um lote passou do que foi enviado. Conte de novo.',
    field: 'counts',
  },
  {
    code: 'stock.transfer_self',
    status: 403,
    message:
      'Quem enviou não confirma o recebimento, e quem enviou ou recebeu não resolve a diferença. Peça a outra pessoa.',
  },
  {
    code: 'stock.transfer_resolution_invalid',
    status: 422,
    message:
      'Resolva cada lote com diferença, e só eles. O lote que venceu na viagem só pode ser registrado como perda em trânsito.',
    field: 'lines',
  },
  {
    code: 'stock.equipment_locked',
    status: 409,
    message: 'Este equipamento já tem leituras: a faixa não muda. Cadastre outro equipamento.',
  },
  {
    code: 'stock.reading_out_of_window',
    status: 422,
    message: 'O horário da medição deve estar nas últimas 24 horas e não pode ser no futuro.',
    field: 'measuredAt',
  },
  // (0.54.0, ADR-0045 etapa 4) Gestão sanitária.
  {
    code: 'stock.evaluation_required',
    status: 409,
    message:
      'Este bloqueio é de qualidade: ele termina só pela avaliação técnica (liberar ou descartar, com a justificativa e o documento).',
  },
  {
    code: 'stock.disposal_invalid',
    status: 422,
    message: 'Escolha perdas físicas desta unidade que ainda não têm descarte registrado.',
    field: 'movementIds',
  },
  {
    code: 'stock.disposal_cancelled',
    status: 409,
    message: 'Este descarte já foi cancelado. Recarregue a página.',
  },
  {
    code: 'stock.attachment_invalid',
    status: 422,
    message: 'Envie um PDF ou uma imagem (JPEG, PNG ou WebP) de até 5 MB.',
  },
  {
    code: 'stock.attachment_limit',
    status: 409,
    message: 'Este registro já tem 5 arquivos.',
  },
  {
    code: 'stock.event_out_of_window',
    status: 422,
    message: 'O início da ocorrência deve estar nos últimos 30 dias e não pode ser no futuro.',
    field: 'startedAt',
  },
  // (0.55.0, ADR-0045 etapa 5) Regras dos alertas e rotinas.
  // (0.57.0, ADR-0045) Cadastro pendente do saldo inicial.
  {
    code: 'stock.pending_item_closed',
    status: 409,
    message: 'Este cadastro pendente não tem mais doses a completar.',
  },
  {
    code: 'stock.pending_doses_exceeded',
    status: 409,
    message: 'As doses informadas passam das doses que ainda estão com cadastro pendente.',
  },
  {
    code: 'stock.pending_completion_open',
    status: 409,
    message: 'Já há um pedido para completar este cadastro aguardando aprovação.',
  },
  // (0.67.0, ADR-0053) Custo médio por CNPJ.
  {
    code: 'stock.cost_not_pending',
    status: 409,
    message: 'Este lote não tem mais dose sem custo nesta unidade. Recarregue a página.',
  },
  {
    code: 'stock.cost_changed',
    status: 409,
    message: 'O número de doses sem custo deste lote mudou. Recarregue a página e confira antes de informar.',
  },
  // (0.70.0, ADR-0054 §11) Insumos.
  { code: 'consumable.name_duplicate', status: 409, message: 'Já existe um insumo com este nome.', field: 'name' },
  { code: 'consumable.gtin_duplicate', status: 409, message: 'Já existe um insumo com este GTIN.', field: 'gtin' },
  {
    code: 'consumable.unit_locked',
    status: 409,
    message: 'A unidade de controle não muda depois do primeiro movimento. Cadastre outro insumo.',
    field: 'unit',
  },
  { code: 'consumable.inactive', status: 409, message: 'Este insumo está desativado.' },
  {
    code: 'consumable.insufficient',
    status: 409,
    message: 'A quantidade passa do saldo do insumo nesta unidade. Confira o saldo ou registre a contagem.',
  },
  {
    code: 'consumable.opening_exists',
    status: 409,
    message: 'Este insumo já tem movimento nesta unidade. Registre a diferença pela contagem.',
  },
  {
    code: 'consumable.cost_unknown',
    status: 409,
    message: 'Este insumo ainda não tem custo neste CNPJ. Registre o saldo inicial com o custo.',
  },
  {
    code: 'consumable.count_changed',
    status: 409,
    message: 'O saldo mudou depois que a tela abriu. Confira o saldo atual e registre a contagem de novo.',
  },
  {
    code: 'consumable.not_reversible',
    status: 409,
    message: 'Este movimento já foi estornado ou não pode ser estornado por aqui.',
  },
  {
    code: 'stock.alert_rule_locked',
    status: 409,
    message: 'Este alerta é de segurança: ele fica sempre ligado, com a prioridade e o limite padrão.',
  },
  {
    code: 'stock.routine_not_due',
    status: 409,
    message: 'O período desta rotina ainda não começou (ela roda a partir das 6h). Tente mais tarde.',
  },
  {
    code: 'stock.routine_done',
    status: 409,
    message: 'Esta rotina já foi concluída no período atual. Recarregue a página.',
  },
  {
    code: 'stock.routine_running',
    status: 409,
    message: 'Esta rotina está rodando agora. Aguarde alguns minutos e recarregue a página.',
  },

  // ------------------------------------------------------------------ vendas e caixa (M05, 0.5.0)
  {
    code: 'sale.invalid_transition',
    status: 409,
    message: 'Esta ação não vale para a venda na situação atual. Recarregue a página.',
  },
  {
    code: 'sale.request_pending',
    status: 409,
    message: 'Já há um pedido de aprovação pendente para esta venda. Aguarde a decisão ou retire o pedido.',
  },
  {
    code: 'sale.entitlement_not_cancellable',
    status: 409,
    message: 'Só se cancelam doses ainda a aplicar (as agendadas saem do agendamento junto).',
  },
  {
    code: 'sale.price_changed',
    status: 409,
    message: 'A tabela de preços mudou desde o rascunho. Confira os novos valores e confirme de novo.',
  },
  /** (0.23.0, C-23) Cancelar preço: só o agendado, antes da vigência. */
  {
    code: 'sale.price_in_effect',
    status: 409,
    message: 'Este preço já está em vigor. Para trocá-lo, cadastre um preço novo.',
  },
  {
    code: 'sale.duplicate_payment_reference',
    status: 409,
    message: 'Este comprovante (código do PIX ou NSU) já foi usado em outro pagamento.',
  },
  {
    code: 'sale.payment_unconfirmed',
    status: 409,
    message: 'Este pagamento ainda não foi confirmado pelo Financeiro: a devolução espera a confirmação.',
  },
  {
    code: 'sale.price_not_found',
    status: 422,
    message: 'Há item sem preço vigente nesta unidade. Peça o cadastro do preço.',
    field: 'items',
  },
  {
    code: 'sale.beneficiary_required',
    status: 422,
    message: 'Quem vai receber a vacina precisa ser um paciente ativo.',
    field: 'items',
  },
  {
    code: 'sale.payer_incomplete',
    status: 422,
    message: 'O pagador precisa estar ativo, com CPF e telefone no cadastro.',
    field: 'payerPersonId',
  },
  {
    code: 'sale.payment_exceeds_balance',
    status: 422,
    message: 'O valor passa do que falta receber nesta venda.',
    field: 'amount',
  },
  {
    code: 'sale.refund_plan_mismatch',
    status: 422,
    message: 'O plano de devolução não confere com o valor a devolver.',
    field: 'refundPlan',
  },
  {
    code: 'sale.exchange_requires_refund',
    status: 422,
    message: 'A troca deixaria valor a devolver: use o pedido de cancelamento.',
    field: 'add',
  },
  {
    code: 'sale.unit_mismatch',
    status: 422,
    message:
      'Faça esta operação na unidade da venda. O pagamento também pode ser recebido no caixa de outra unidade do mesmo CNPJ.',
    field: 'unitId',
  },
  {
    code: 'sale.self_approval',
    status: 403,
    message: 'Quem criou, editou ou pediu não pode aprovar. Peça a outra pessoa.',
  },
  {
    code: 'sale.over_discount_limit',
    status: 403,
    message: 'O desconto passa da sua alçada. Peça a quem tem alçada maior.',
  },
  {
    code: 'cash.session_required',
    status: 409,
    message: 'Abra o seu caixa nesta unidade antes de receber.',
  },
  {
    code: 'cash.session_already_open',
    status: 409,
    message: 'Você já tem um caixa aberto nesta unidade.',
  },
  {
    code: 'cash.session_not_open',
    status: 409,
    message: 'Esta sessão de caixa não está aberta.',
  },
  {
    code: 'cash.session_day_over',
    status: 409,
    message: 'Esta sessão é de outro dia: faça a sangria, feche o caixa e abra uma sessão nova.',
  },
  {
    code: 'cash.register_busy',
    status: 409,
    message: 'Este caixa tem uma sessão que ainda não foi fechada.',
    field: 'registerId',
  },
  {
    code: 'cash.insufficient_balance',
    status: 409,
    message: 'Não há dinheiro suficiente no caixa para esta saída.',
  },
  {
    code: 'cash.no_safe',
    status: 409,
    message: 'A unidade não tem um cofre cadastrado. Peça o cadastro ao Financeiro.',
  },
  {
    code: 'cash.expense_over_limit',
    status: 422,
    message: 'A despesa passa do limite por lançamento da unidade.',
    field: 'amount',
  },
  {
    code: 'cash.session_not_owner',
    status: 403,
    message: 'Só quem abriu a sessão pode operá-la.',
  },
  {
    code: 'cash.self_confirmation',
    status: 403,
    message: 'Quem operou a sessão não confere o próprio caixa. Peça a outra pessoa.',
  },
  // 0.5.4 (decisão 21): o caixa não fecha com suprimento esperando a confirmação.
  {
    code: 'cash.supply_pending',
    status: 409,
    message: 'Há um suprimento esperando a confirmação de outra pessoa. Peça a entrega ou a recusa antes de fechar.',
  },
  // 0.16.0 (decisão 36): receita extra acima do limite por lançamento da unidade.
  {
    code: 'cash.income_over_limit',
    status: 422,
    message: 'A receita extra passa do limite por lançamento da unidade.',
    field: 'amount',
  },
  // 0.16.0 (decisão 35): o pedido de estorno é decidido antes de fechar o caixa ou de receber a sangria.
  {
    code: 'cash.reversal_pending',
    status: 409,
    message: 'Há um pedido de estorno esperando a decisão de outra pessoa. Ele precisa ser decidido antes.',
  },
  // 0.5.4 (decisão 20): o fechamento forçado não tira das mãos de quem está trabalhando.
  {
    code: 'cash.session_active',
    status: 409,
    message: 'Este caixa está em uso. O fechamento forçado vale para sessão de outro dia ou sem movimento há 2 horas.',
  },

  // ------------------------------------------------------------------ financeiro (M06, 0.5.0)
  {
    code: 'finance.invalid_transition',
    status: 409,
    message: 'Esta ação não vale para o registro na situação atual. Recarregue a página.',
  },
  {
    code: 'finance.account_inactive',
    status: 409,
    message: 'Esta conta está desativada.',
  },
  {
    code: 'finance.account_has_balance',
    status: 409,
    message: 'A conta ainda tem saldo: transfira o saldo antes de desativá-la.',
  },
  {
    code: 'finance.insufficient_balance',
    status: 409,
    message: 'Não há saldo suficiente na conta para esta saída.',
  },
  {
    code: 'finance.opening_closed',
    status: 409,
    message: 'Esta conta já tem movimento: o saldo inicial só vale na implantação.',
  },
  {
    code: 'finance.name_duplicate',
    status: 409,
    message: 'Já existe um cadastro com este nome.',
    field: 'name',
  },
  {
    code: 'finance.category_system',
    status: 409,
    message: 'Categorias do sistema não mudam.',
  },
  {
    code: 'finance.entity_mismatch',
    status: 422,
    message: 'A conta precisa ser do mesmo CNPJ e da mesma unidade.',
  },
  {
    code: 'finance.self_approval',
    status: 403,
    message: 'Quem pediu não pode aprovar. Peça a outra pessoa.',
  },

  // ------------------------------------------------------------------ empresas e contratos (0.6.0, Etapa 4b)
  {
    code: 'company.cnpj_duplicate',
    status: 409,
    message: 'Já existe uma empresa com este CNPJ.',
    field: 'cnpj',
  },
  {
    code: 'company.inactive',
    status: 409,
    message: 'Esta empresa está desativada.',
    field: 'companyId',
  },
  {
    code: 'contract.inactive',
    status: 409,
    message: 'O contrato não está ativo ou está fora da vigência.',
    field: 'contractId',
  },
  {
    code: 'contract.invalid_transition',
    status: 409,
    message: 'Esta ação não vale para o contrato na situação atual. Recarregue a página.',
  },
  {
    code: 'contract.has_sales',
    status: 409,
    message: 'O contrato já tem vendas: não pode ser cancelado. Encerre o contrato.',
  },
  {
    code: 'contract.prices_required',
    status: 422,
    message: 'Informe ao menos um item com preço antes de ativar o contrato.',
    field: 'prices',
  },
  {
    code: 'contract.item_not_covered',
    status: 422,
    message: 'Este item não está no contrato.',
  },
  // (0.89.0, ADR-0067) condições, aditivos e importação do contrato em PDF
  {
    code: 'contract.agreement_discount',
    status: 422,
    message: 'O preço do convênio já é o combinado e não aceita outro desconto.',
  },
  {
    code: 'contract.payer_mismatch',
    status: 422,
    message: 'Este contrato é pago de outro jeito. No convênio, quem paga é o beneficiário; no empresarial, a empresa.',
    field: 'contractId',
  },
  {
    code: 'contract.self_approval',
    status: 403,
    message: 'Quem lançou ou alterou não pode aprovar. Peça a outra pessoa.',
  },
  {
    code: 'contract.amendment_pending',
    status: 409,
    message: 'Este contrato já tem um aditivo aguardando aprovação. Aprove ou recuse antes de lançar outro.',
  },
  {
    code: 'contract_import.file_invalid',
    status: 422,
    message: 'Não foi possível abrir o arquivo. Envie o contrato em PDF, até 15 MB.',
    field: 'file',
  },
  {
    code: 'contract_import.too_many_files',
    status: 422,
    message: 'Esta importação já tem o máximo de 8 arquivos.',
    field: 'file',
  },
  {
    code: 'contract_import.still_reading',
    status: 409,
    message: 'A leitura ainda não terminou. Aguarde alguns instantes.',
  },
  {
    code: 'contract_import.incomplete',
    status: 422,
    message: 'Faltam informações para confirmar o cadastro. Confira os campos destacados.',
  },
  {
    code: 'contract_import.closed',
    status: 409,
    message: 'Esta importação já foi concluída ou descartada.',
  },
  {
    code: 'finance.settlement_exceeds_open',
    status: 422,
    message: 'A baixa passa do que falta no título.',
  },
  {
    code: 'finance.title_not_approved',
    status: 409,
    message: 'Esta conta a pagar ainda precisa da aprovação de outra pessoa antes do pagamento.',
  },
  {
    // Decisão 29 (0.6.2).
    code: 'finance.charges_not_authorized',
    status: 422,
    message:
      'Os juros, a multa, o desconto ou as retenções passam do que foi autorizado para este título. Peça a autorização de outra pessoa com aprovação no financeiro.',
  },
  // (0.78.0, ADR-0059) Conciliação bancária.
  {
    code: 'finance.bank_statement_invalid',
    status: 422,
    message: 'Não foi possível ler o extrato. Envie o arquivo OFX original, baixado no site do banco.',
  },
  {
    code: 'finance.bank_statement_other_account',
    status: 422,
    message: 'O extrato é de outra conta. Confira a conta escolhida e os dados dela no cadastro.',
  },
  {
    code: 'finance.reconciliation_mismatch',
    status: 422,
    message: 'A soma dos lançamentos do banco precisa ser igual à dos lançamentos do CRM.',
  },
  {
    code: 'finance.bank_line_reconciled',
    status: 409,
    message: 'Este lançamento do banco já foi conciliado ou ignorado. Atualize a tela.',
  },
  {
    code: 'finance.movement_reconciled',
    status: 409,
    message: 'Este lançamento já foi conciliado com o extrato do banco. Desfaça a conciliação antes.',
  },
  {
    code: 'finance.reconciliation_undone',
    status: 409,
    message: 'Esta conciliação já foi desfeita. Atualize a tela.',
  },
  {
    code: 'finance.installments_mismatch',
    status: 422,
    message: 'A soma das duplicatas passa do total da nota.',
    field: 'installments',
  },
  // 0.85.0 (ADR-0064): o documento da conta.
  {
    code: 'finance.payment_code_in_use',
    status: 409,
    message: 'Este código de pagamento já está em outra conta. Procure a conta antes de lançar de novo.',
    field: 'paymentCode',
  },
  {
    code: 'finance.attachment_invalid',
    status: 422,
    message: 'Envie o PDF, a foto (JPEG, PNG ou WebP) ou o XML da nota, de até 5 MB.',
  },
  {
    code: 'finance.attachment_limit',
    status: 409,
    message: 'Esta conta já tem 10 arquivos.',
  },
  // 0.94.0 (ADR-0071): os boletos vinculados à nota.
  {
    code: 'finance.possible_duplicate',
    status: 409,
    message: 'Esta compra parece já estar em Contas a pagar. Abra a conta que existe antes de lançar outra.',
  },
  {
    code: 'finance.preview_changed',
    status: 409,
    message: 'A conta mudou depois da prévia. Nada foi gravado. Confira a prévia nova e confirme de novo.',
  },
  {
    code: 'finance.boleto_pending',
    status: 422,
    message: 'Ainda há uma pendência nos boletos. Resolva ou deixe o boleto fora antes de vincular.',
  },
  {
    code: 'finance.boleto_draft_closed',
    status: 409,
    message: 'Esta conferência já terminou ou foi descartada.',
  },
  {
    code: 'finance.boleto_draft_limit',
    status: 409,
    message: 'Há conferências demais guardadas nesta unidade, ou arquivos demais nesta. Termine ou descarte alguma.',
  },
  {
    code: 'finance.schedule_total',
    status: 422,
    message: 'A soma das parcelas precisa ser igual ao saldo sem boleto da conta.',
    field: 'parcels',
  },
  {
    code: 'finance.schedule_locked',
    status: 409,
    message: 'O saldo desta conta não pode ser parcelado agora.',
  },
  {
    code: 'finance.boleto_paid',
    status: 409,
    message: 'Esta parcela já tem pagamento. Estorne a baixa antes de mudar o boleto.',
  },
  {
    code: 'finance.operation_undone',
    status: 409,
    message: 'Esta mudança já foi desfeita. Atualize a tela.',
  },
  {
    code: 'finance.operation_not_last',
    status: 409,
    message:
      'A conta mudou depois desta operação. Desfaça primeiro a mudança mais recente, ou troque e desvincule o boleto na própria parcela.',
  },
  // M10c (0.33.0, ADR-0030): o acerto mensal entre CNPJs.
  {
    code: 'intercompany.month_open',
    status: 409,
    message: 'Este mês ainda não terminou em todas as unidades. Feche o acerto depois do último dia do mês.',
    field: 'competence',
  },
  {
    code: 'intercompany.already_closed',
    status: 409,
    message: 'Este mês já tem um acerto fechado. Para refazer, estorne o fechamento antes.',
    field: 'competence',
  },
  {
    code: 'intercompany.nothing_to_close',
    status: 409,
    message: 'Não há repasses em aberto até este mês.',
    field: 'competence',
  },
  {
    code: 'intercompany.closing_state',
    status: 409,
    message: 'Este fechamento já foi estornado.',
  },
  {
    code: 'intercompany.closing_settled',
    status: 409,
    message: 'Um título deste acerto já tem baixa. Estorne a baixa no Financeiro antes de estornar o fechamento.',
  },
  {
    code: 'intercompany.self_reversal',
    status: 403,
    message: 'Quem fechou o acerto não o estorna. Peça a outra pessoa com aprovação no financeiro.',
  },
  {
    code: 'intercompany.no_unit',
    status: 409,
    message: 'Um dos CNPJs do acerto não tem unidade ativa para receber o título.',
  },
  {
    code: 'finance.category_required',
    status: 422,
    message: 'Informe a categoria do título antes de seguir.',
    field: 'categoryId',
  },
  // ------------------------------------------------------------------ limites da rede (0.30.4, ADR-0031)
  {
    code: 'tenant.unit_limit_reached',
    status: 409,
    message: 'A rede chegou ao limite de unidades ativas. Desative uma unidade ou fale com a equipe da plataforma.',
  },
  {
    code: 'tenant.user_limit_reached',
    status: 409,
    message: 'A rede chegou ao limite de usuários ativos. Desative um usuário ou fale com a equipe da plataforma.',
  },
  // ------------------------------------------------------------------ marca da rede (0.30.3, ADR-0029)
  {
    code: 'brand.logo_invalid',
    status: 422,
    message: 'Envie o logotipo em PNG, JPEG ou WebP, com até 200 KB e lados entre 16 e 4096 pixels.',
    field: 'logo',
  },
  // ------------------------------------------------------------------ exportação da rede (0.30.1, ADR-0027)
  {
    code: 'tenant_export.already_open',
    status: 409,
    message: 'Já existe uma exportação pedida ou pronta. Baixe, confirme ou cancele a atual antes de pedir outra.',
  },
  {
    code: 'tenant_export.not_ready',
    status: 409,
    message: 'Esta exportação não está pronta para baixar.',
  },
  {
    code: 'tenant_export.not_open',
    status: 409,
    message: 'Esta exportação já foi recebida, cancelada ou venceu.',
  },
  {
    code: 'tenant_export.not_downloaded',
    status: 409,
    message: 'Baixe o arquivo e confira que ele abre com a senha antes de confirmar o recebimento.',
  },
  {
    code: 'tenant_export.download_limit_reached',
    status: 429,
    message: 'Esta exportação já foi baixada o número máximo de vezes. Confirme o recebimento ou cancele e peça outra.',
  },
  // ------------------------------------------------------------------ leitura de documentos (0.39.0, ADR-0037)
  // Nenhum cita o conteúdo do documento. A IA indisponível ou no limite não é erro: a leitura grátis volta com aviso.
  {
    code: 'document.file_invalid',
    status: 422,
    message: 'Não foi possível abrir o arquivo. Envie o PDF ou a foto (JPG, PNG ou WebP), até 5 MB.',
    field: 'file',
  },
  // ------------------------------------------------------------------ importação de planilhas (0.34.0, ADR-0033)
  // Nenhum destes cita valores da planilha: o `detail`, quando há, diz só a linha, a coluna esperada ou o limite.
  {
    code: 'data_import.file_invalid',
    status: 422,
    message: 'Não foi possível ler a planilha. Envie o arquivo .xlsx do Excel (sem senha) ou um .csv.',
    field: 'file',
  },
  {
    code: 'data_import.header_invalid',
    status: 422,
    message: 'A primeira linha da planilha não tem as colunas esperadas. Confira o cabeçalho e envie de novo.',
    field: 'file',
  },
  {
    code: 'data_import.no_rows',
    status: 422,
    message: 'A planilha não tem nenhuma linha preenchida abaixo do cabeçalho.',
    field: 'file',
  },
  {
    code: 'data_import.too_many_rows',
    status: 422,
    message: 'A planilha tem mais de 10.000 linhas. Divida o arquivo e envie em partes.',
    field: 'file',
  },
  {
    code: 'data_import.unit_required',
    status: 422,
    message: 'Mude a unidade ativa para a dos pacientes antes de enviar a planilha.',
  },
  {
    code: 'data_import.real_data_not_ready',
    status: 409,
    message:
      'O servidor ainda não está preparado para dados reais de pacientes. Siga os passos de "Antes de dados reais" ' +
      'do roteiro de produção antes de importar pacientes. A planilha de fornecedores pode ser enviada.',
  },
  {
    code: 'data_import.already_open',
    status: 409,
    message:
      'Já existe uma importação em andamento na rede. Cadastre, cancele ou espere a atual terminar antes de enviar outra.',
  },
  {
    code: 'data_import.not_ready',
    status: 409,
    message:
      'Esta importação não está com a prévia pronta para cadastrar (ainda conferindo, já cadastrada ou vencida).',
  },
  {
    code: 'data_import.not_cancelable',
    status: 409,
    message: 'Esta importação já começou a cadastrar ou terminou: não dá mais para cancelar.',
  },
  {
    code: 'data_import.not_owner',
    status: 403,
    message:
      'Só quem enviou a planilha pode confirmar o cadastro. Cancele esta importação e envie de novo, se preciso.',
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
