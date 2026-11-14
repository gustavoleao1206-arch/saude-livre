import { z } from 'zod';
import { CursorQuerySchema, IsoDateTimeSchema, pageOf, searchText, UuidSchema } from './common.js';

/** Ações auditadas no M01 (domínio.verbo). Novos módulos acrescentam as suas. */
export const AUDIT_ACTIONS = [
  'auth.login_succeeded',
  'auth.login_failed',
  'auth.password_verified',
  'auth.account_locked',
  'auth.mfa_locked',
  'auth.logout',
  'auth.mfa_enrolled',
  'auth.mfa_verified',
  'auth.mfa_failed',
  'auth.recovery_code_used',
  'auth.mfa_trusted_device_used',
  'auth.trusted_device_revoked',
  'auth.password_changed',
  'auth.session_revoked',
  'auth.access_denied',
  'me.active_unit_changed',
  'legal_entity.created',
  'legal_entity.updated',
  'legal_entity.deactivated',
  'legal_entity.reactivated',
  'unit.created',
  'unit.updated',
  'unit.deactivated',
  'unit.reactivated',
  'user.created',
  'user.password_reset_by_admin',
  'user.updated',
  'user.email_changed',
  'user.deactivated',
  'user.reactivated',
  'user.mfa_reset',
  'user.memberships_replaced',
  'role.created',
  'role.updated',
  'role.deleted',
  'settings.security_updated',
  // M02 — pacientes e consentimentos (0.3.0). Sem nome do paciente no evento (`entityLabel` nulo).
  'patient.searched',
  'patient.created',
  'patient.updated',
  'patient.viewed',
  'patient.identifiers_revealed',
  'patient.duplicate_acknowledged',
  'patient.inactivated',
  'patient.marked_duplicate',
  'patient.reactivated',
  'patient.guardian_linked',
  'patient.guardian_updated',
  'patient.guardian_ended',
  'patient.consent_recorded',
  'patient.usage_limit_reached',
  'consent_term.drafted',
  'consent_term.published',
  // M03/M04 — catálogo, fornecedores, compras, estoque e cadeia de frio (0.4.0).
  'vaccine.created',
  'vaccine.updated',
  'vaccine.deactivated',
  'vaccine.reactivated',
  'vaccine_product.created',
  'vaccine_product.updated',
  'vaccine_product.deactivated',
  'vaccine_product.reactivated',
  'supplier.created',
  'supplier.updated',
  'supplier.deactivated',
  'supplier.reactivated',
  'purchase_approval_limits.updated',
  'purchase_order.created',
  'purchase_order.updated',
  'purchase_order.submitted',
  'purchase_order.approved',
  'purchase_order.rejected',
  'purchase_order.sent',
  'purchase_order.cancelled',
  'purchase_order.closed',
  'stock.received',
  'stock.request_created',
  'stock.request_approved',
  'stock.request_rejected',
  'stock.loss_posted',
  'stock.block_created',
  'stock.block_released',
  'stock.block_discarded',
  'stock.recall_created',
  'stock.recall_ended',
  'stock.inventory_opened',
  'stock.inventory_counted',
  'stock.inventory_submitted',
  'stock.inventory_approved',
  'stock.inventory_cancelled',
  'stock.minimums_updated',
  'stock.ledger_divergence',
  'cold_equipment.created',
  'cold_equipment.updated',
  'cold_equipment.deactivated',
  'cold_equipment.reactivated',
  'cold_chain.reading_out_of_range',
  'cold_chain.reading_corrected',
  'cold_chain.correction_confirmed',
  'supplier.contact_viewed',
] as const;
export const AuditActionSchema = z.enum(AUDIT_ACTIONS, { error: 'Selecione uma ação válida' });
export type AuditAction = z.infer<typeof AuditActionSchema>;

export const AuditOutcomeSchema = z.enum(['success', 'failure', 'denied'], { error: 'Selecione um resultado válido' });
export type AuditOutcome = z.infer<typeof AuditOutcomeSchema>;

/** Tipo da entidade afetada pelo evento. */
export const AUDIT_ENTITY_TYPES = [
  'legal_entity',
  'unit',
  'user',
  'role',
  'membership',
  'session',
  'settings',
  'trusted_device',
  'patient',
  'patient_guardian',
  'consent_term',
  'vaccine',
  'vaccine_product',
  'supplier',
  'purchase_order',
  'stock_receipt',
  'stock_request',
  'stock_block',
  'stock_recall',
  'stock_inventory',
  'stock_lot',
  'cold_equipment',
] as const;
export const AuditEntityTypeSchema = z.enum(AUDIT_ENTITY_TYPES, { error: 'Selecione um tipo válido' });
export type AuditEntityType = z.infer<typeof AuditEntityTypeSchema>;

/** Rótulos pt-BR para filtros e para a tabela da auditoria (todo código precisa de rótulo). */
export const AUDIT_ACTION_LABELS: Record<AuditAction, string> = {
  'auth.login_succeeded': 'Login realizado',
  'auth.login_failed': 'Falha de login',
  'auth.password_verified': 'Senha conferida (login com passo pendente)',
  'auth.account_locked': 'Acesso bloqueado por tentativas',
  'auth.mfa_locked': 'MFA bloqueado (redefinição pelo administrador)',
  'auth.logout': 'Logout',
  'auth.mfa_enrolled': 'MFA cadastrado',
  'auth.mfa_verified': 'MFA verificado',
  'auth.mfa_failed': 'Falha de MFA',
  'auth.recovery_code_used': 'Código de recuperação usado',
  'auth.mfa_trusted_device_used': 'Acesso por dispositivo confiável',
  'auth.trusted_device_revoked': 'Dispositivo confiável removido',
  'auth.password_changed': 'Senha alterada',
  'auth.session_revoked': 'Sessão encerrada',
  'auth.access_denied': 'Acesso negado',
  'me.active_unit_changed': 'Unidade ativa alterada',
  'legal_entity.created': 'CNPJ cadastrado',
  'legal_entity.updated': 'CNPJ alterado',
  'legal_entity.deactivated': 'CNPJ desativado',
  'legal_entity.reactivated': 'CNPJ reativado',
  'unit.created': 'Unidade cadastrada',
  'unit.updated': 'Unidade alterada',
  'unit.deactivated': 'Unidade desativada',
  'unit.reactivated': 'Unidade reativada',
  'user.created': 'Usuário cadastrado',
  'user.password_reset_by_admin': 'Senha provisória gerada pelo administrador',
  'user.updated': 'Usuário alterado',
  'user.email_changed': 'E-mail do usuário alterado',
  'user.deactivated': 'Usuário desativado',
  'user.reactivated': 'Usuário reativado',
  'user.mfa_reset': 'MFA redefinido pelo administrador',
  'user.memberships_replaced': 'Vínculos alterados',
  'role.created': 'Papel criado',
  'role.updated': 'Papel alterado',
  'role.deleted': 'Papel excluído',
  'settings.security_updated': 'Configurações de segurança alteradas',
  'patient.searched': 'Busca de pacientes',
  'patient.created': 'Paciente cadastrado',
  'patient.updated': 'Cadastro de paciente alterado',
  'patient.viewed': 'Cadastro de paciente aberto',
  'patient.identifiers_revealed': 'Documentos completos exibidos',
  'patient.duplicate_acknowledged': 'Cadastrado apesar de provável duplicidade',
  'patient.inactivated': 'Cadastro de paciente inativado',
  'patient.marked_duplicate': 'Cadastro marcado como duplicado',
  'patient.reactivated': 'Cadastro de paciente reativado',
  'patient.guardian_linked': 'Responsável vinculado',
  'patient.guardian_updated': 'Vínculo de responsável alterado',
  'patient.guardian_ended': 'Vínculo de responsável encerrado',
  'patient.consent_recorded': 'Consentimento registrado',
  'patient.usage_limit_reached': 'Limite de consultas a pacientes atingido',
  'consent_term.drafted': 'Rascunho de termo de consentimento criado',
  'consent_term.published': 'Termo de consentimento publicado',
  'vaccine.created': 'Vacina cadastrada',
  'vaccine.updated': 'Vacina alterada',
  'vaccine.deactivated': 'Vacina desativada',
  'vaccine.reactivated': 'Vacina reativada',
  'vaccine_product.created': 'Apresentação cadastrada',
  'vaccine_product.updated': 'Apresentação alterada',
  'vaccine_product.deactivated': 'Apresentação desativada',
  'vaccine_product.reactivated': 'Apresentação reativada',
  'supplier.created': 'Fornecedor cadastrado',
  'supplier.updated': 'Fornecedor alterado',
  'supplier.deactivated': 'Fornecedor desativado',
  'supplier.reactivated': 'Fornecedor reativado',
  'purchase_approval_limits.updated': 'Alçadas de aprovação alteradas',
  'purchase_order.created': 'Pedido de compra criado',
  'purchase_order.updated': 'Pedido de compra alterado',
  'purchase_order.submitted': 'Pedido de compra submetido',
  'purchase_order.approved': 'Pedido de compra aprovado',
  'purchase_order.rejected': 'Pedido de compra rejeitado',
  'purchase_order.sent': 'Pedido de compra enviado',
  'purchase_order.cancelled': 'Pedido de compra cancelado',
  'purchase_order.closed': 'Pedido de compra encerrado',
  'stock.received': 'Recebimento registrado',
  'stock.request_created': 'Pedido de aprovação no estoque criado',
  'stock.request_approved': 'Pedido do estoque aprovado',
  'stock.request_rejected': 'Pedido do estoque rejeitado',
  'stock.loss_posted': 'Perda registrada',
  'stock.block_created': 'Bloqueio criado',
  'stock.block_released': 'Bloqueio liberado',
  'stock.block_discarded': 'Doses bloqueadas descartadas',
  'stock.recall_created': 'Recolhimento registrado',
  'stock.recall_ended': 'Recolhimento encerrado',
  'stock.inventory_opened': 'Inventário aberto',
  'stock.inventory_counted': 'Contagem de inventário registrada',
  'stock.inventory_submitted': 'Inventário submetido',
  'stock.inventory_approved': 'Inventário aprovado',
  'stock.inventory_cancelled': 'Inventário cancelado',
  'stock.minimums_updated': 'Estoque mínimo alterado',
  'stock.ledger_divergence': 'Saldo divergente do livro-razão',
  'cold_equipment.created': 'Equipamento de refrigeração cadastrado',
  'cold_equipment.updated': 'Equipamento de refrigeração alterado',
  'cold_equipment.deactivated': 'Equipamento de refrigeração desativado',
  'cold_equipment.reactivated': 'Equipamento de refrigeração reativado',
  'cold_chain.reading_out_of_range': 'Temperatura fora da faixa registrada',
  'cold_chain.reading_corrected': 'Leitura de temperatura corrigida',
  'cold_chain.correction_confirmed': 'Correção de leitura de temperatura confirmada',
  'supplier.contact_viewed': 'Contato do fornecedor consultado',
};

export const AUDIT_OUTCOME_LABELS: Record<AuditOutcome, string> = {
  success: 'Sucesso',
  failure: 'Falha',
  denied: 'Negado',
};

export const AUDIT_ENTITY_TYPE_LABELS: Record<AuditEntityType, string> = {
  legal_entity: 'CNPJ',
  unit: 'Unidade',
  user: 'Usuário',
  role: 'Papel',
  membership: 'Vínculo',
  session: 'Sessão',
  settings: 'Configurações',
  trusted_device: 'Dispositivo confiável',
  patient: 'Paciente',
  patient_guardian: 'Vínculo de responsável',
  consent_term: 'Termo de consentimento',
  vaccine: 'Vacina',
  vaccine_product: 'Apresentação',
  supplier: 'Fornecedor',
  purchase_order: 'Pedido de compra',
  stock_receipt: 'Recebimento',
  stock_request: 'Pedido do estoque',
  stock_block: 'Bloqueio',
  stock_recall: 'Recolhimento',
  stock_inventory: 'Inventário',
  stock_lot: 'Lote',
  cold_equipment: 'Equipamento de refrigeração',
};

export const AuditEventSchema = z
  .object({
    id: UuidSchema,
    occurredAt: IsoDateTimeSchema,
    action: AuditActionSchema,
    outcome: AuditOutcomeSchema,
    actor: z.object({ userId: UuidSchema, name: z.string() }).nullable(),
    unitId: UuidSchema.nullable(),
    /** Nome da unidade gravado com o evento (vale mesmo se a unidade for renomeada ou desativada). */
    unitName: z.string().nullable(),
    entityType: AuditEntityTypeSchema.nullable(),
    entityId: z.string().nullable(),
    /**
     * Texto de exibição do alvo gravado com o evento, já mascarado (ex.: "Ana Souza", "MCZ-01",
     * "Papel Financeiro"). Nunca contém e-mail completo, senha, token nem dado de saúde.
     * Pacientes (0.3.0): sempre nulo, para a futura anonimização valer também na trilha imutável; a
     * tela mostra "Paciente" (ou o nome atual, a quem tem `patients.read`).
     */
    entityLabel: z.string().nullable(),
    /** IP parcial (ex.: "177.12.x.x"). */
    ipHint: z.string().nullable(),
    requestId: z.string().nullable(),
    /** Antes/depois dos campos alterados, com dados sensíveis já mascarados pela API. */
    changes: z.record(z.string(), z.unknown()).nullable(),
  })
  .meta({ id: 'AuditEvent' });
export type AuditEvent = z.infer<typeof AuditEventSchema>;

/** Período máximo de uma consulta de auditoria (dias). */
export const AUDIT_MAX_RANGE_DAYS = 366;
const DAY_MS = 86_400_000;

/**
 * Filtros de `GET /audit-events`. Com `from` e `to`: exige `from <= to` e período de no
 * máximo 366 dias. Sem `to`, a API usa o momento atual e aplica o mesmo limite.
 */
export const AuditEventListQuerySchema = CursorQuerySchema.extend({
  action: AuditActionSchema.optional(),
  outcome: AuditOutcomeSchema.optional(),
  actorUserId: UuidSchema.optional(),
  unitId: UuidSchema.optional(),
  entityType: AuditEntityTypeSchema.optional(),
  entityId: searchText(100).optional(),
  from: IsoDateTimeSchema.optional(),
  to: IsoDateTimeSchema.optional(),
}).superRefine((q, ctx) => {
  if (typeof q.from !== 'string' || typeof q.to !== 'string') return;
  const from = Date.parse(q.from);
  const to = Date.parse(q.to);
  if (Number.isNaN(from) || Number.isNaN(to)) return;
  if (from > to) {
    ctx.addIssue({ code: 'custom', path: ['to'], message: 'A data final deve ser igual ou posterior à inicial' });
  } else if (to - from > AUDIT_MAX_RANGE_DAYS * DAY_MS) {
    ctx.addIssue({
      code: 'custom',
      path: ['to'],
      message: `O período deve ter no máximo ${AUDIT_MAX_RANGE_DAYS} dias`,
    });
  }
});
export type AuditEventListQuery = z.input<typeof AuditEventListQuerySchema>;
export type AuditEventListQueryParsed = z.output<typeof AuditEventListQuerySchema>;

export const AuditEventPageSchema = pageOf(AuditEventSchema).meta({ id: 'AuditEventPage' });
export type AuditEventPage = z.infer<typeof AuditEventPageSchema>;
