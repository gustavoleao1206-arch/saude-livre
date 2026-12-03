import type { TenantTransactionClient } from './tenant-transaction.js';

/**
 * (M15a, ADR-0026 e ADR-0034) A rede continua OPERANDO, dentro desta transação? Ativa e fora do encerramento: a rede
 * em encerramento (`closing_started_at`) não recebe dado novo de rotina, fila nem carga, desde o começo do
 * encerramento. As rotinas, as filas e as cargas em segundo plano leem a lista de redes (ou recebem a sessão) no começo
 * e trabalham por minutos: antes de começar o trabalho de uma rede, e antes de cada chamada externa, conferem de novo.
 *
 * `FOR SHARE`: a suspensão e o começo do encerramento (o UPDATE da linha da rede) esperam esta transação terminar, ou
 * esta já enxerga a rede parada. O `sl_app` vê só a própria rede (RLS `tenant_isolation`, com o `app.tenant_id`).
 */
export async function tenantStillActive(tx: TenantTransactionClient, tenantId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM tenants
    WHERE id = ${tenantId}::uuid AND status = 'active' AND closing_started_at IS NULL FOR SHARE`;
  return rows.length > 0;
}

/** A rede foi suspensa (ou entrou em encerramento) no meio do trabalho: quem chama desfaz a reserva e não grava nada. */
export class TenantInactiveError extends Error {
  override readonly name = 'TenantInactiveError';
  constructor() {
    super('A rede foi suspensa no meio do trabalho.');
  }
}

/**
 * A fase da rede no ciclo de vida (ADR-0034), pelas colunas de `tenants`. "Lacrando" é a comparação do lacre em curso:
 * nada entra na rede, nem o login.
 */
export type TenantPhase = 'active' | 'suspended' | 'closing' | 'sealing' | 'closed' | 'purging' | 'purged';

export interface TenantLifecycleRow {
  readonly status: string;
  readonly closingStartedAt: Date | null;
  readonly sealingStartedAt: Date | null;
  readonly closedAt: Date | null;
  readonly purgeStartedAt: Date | null;
  readonly purgedAt: Date | null;
}

export function tenantPhase(row: TenantLifecycleRow): TenantPhase {
  if (row.purgedAt) return 'purged';
  if (row.purgeStartedAt) return 'purging';
  if (row.closedAt) return 'closed';
  if (row.sealingStartedAt) return 'sealing';
  if (row.closingStartedAt) return 'closing';
  return row.status === 'active' ? 'active' : 'suspended';
}

/** Congelada: em encerramento, lacrando, lacrada, em eliminação ou eliminada. Nada grava dado novo da rede. */
export const isFrozen = (phase: TenantPhase): boolean => phase !== 'active' && phase !== 'suspended';

/** As colunas da fase, para os SELECTs (`SELECT ${PHASE_COLUMNS} FROM tenants ...`). */
type PhaseRow = TenantLifecycleRow;

/**
 * A fase da rede DENTRO da transação que vai gravar, travando a linha dela (`FOR SHARE`): o começo do encerramento e a
 * marca do lacre (UPDATEs da linha) esperam esta transação terminar, ou esta já os enxerga. É a conferência de quem grava
 * na rede em encerramento (o login, a exportação, a redefinição de senha, a recuperação, o webhook).
 */
export async function lockedTenantPhase(tx: TenantTransactionClient, tenantId: string): Promise<TenantPhase> {
  const [row] = await tx.$queryRaw<PhaseRow[]>`
    SELECT status, closing_started_at AS "closingStartedAt", sealing_started_at AS "sealingStartedAt",
           closed_at AS "closedAt", purge_started_at AS "purgeStartedAt", purged_at AS "purgedAt"
    FROM tenants WHERE id = ${tenantId}::uuid FOR SHARE`;
  return row ? tenantPhase(row) : 'purged';
}

/** A fase da rede, sem trava (uma leitura). */
export async function readTenantPhase(tx: TenantTransactionClient, tenantId: string): Promise<TenantPhase> {
  const [row] = await tx.$queryRaw<PhaseRow[]>`
    SELECT status, closing_started_at AS "closingStartedAt", sealing_started_at AS "sealingStartedAt",
           closed_at AS "closedAt", purge_started_at AS "purgeStartedAt", purged_at AS "purgedAt"
    FROM tenants WHERE id = ${tenantId}::uuid`;
  return row ? tenantPhase(row) : 'purged';
}

/** (ADR-0034) A explicação da recusa na rede em encerramento. */
export const CLOSING_DETAIL =
  'A rede está em encerramento: só o acesso para baixar e confirmar a exportação final continua disponível.';
/** (ADR-0034) A explicação da recusa durante o lacre. */
export const SEALING_DETAIL = 'A rede está sendo encerrada agora: o acesso não está disponível.';

/** (ADR-0034) A permissão de quem entra na rede em encerramento: só quem baixa e confirma a exportação final. */
export const CLOSING_ACCESS_PERMISSION = 'admin.data.export';

/** A pessoa tem a permissão da exportação em algum vínculo (a rede em encerramento só aceita quem a tem). */
export async function holdsClosingAccess(tx: TenantTransactionClient, userId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<{ ok: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM memberships m
      JOIN role_permissions rp ON rp.tenant_id = m.tenant_id AND rp.role_id = m.role_id
      WHERE m.user_id = ${userId}::uuid AND rp.permission_code = ${CLOSING_ACCESS_PERMISSION}) AS ok`;
  return row?.ok === true;
}
