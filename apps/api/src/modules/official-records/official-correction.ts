import { OFFICIAL_RECORD_REVIEW_CODES } from '@sl/contracts';
import type { TenantTransactionClient } from '../../core/tenancy/tenant-transaction.js';

/**
 * A correção de um registro na Central, vista pela fila oficial (ADR-0072). Um registro na RNDS tem um identificador local
 * (o da aplicação que o criou) e aceita uma retificação. Quem corrige uma dose já aceita continua o mesmo registro; nada
 * é excluído, nem agora nem sozinho depois.
 */
export interface OfficialSend {
  readonly id: string;
  readonly application_id: string;
  readonly kind: string;
  readonly status: string;
  readonly last_error_code: string | null;
  readonly decision: string | null;
  readonly corrects_application_id: string | null;
  readonly replaces_external_id: string | null;
  readonly context_sealed: Uint8Array | null;
  readonly deadline_hours: number;
}

const review = (o: OfficialSend) => OFFICIAL_RECORD_REVIEW_CODES.includes(o.last_error_code ?? '');
/** Nada chegou à RNDS por esta linha: a que espera, a recusada e a que esgotou as tentativas. */
export const isUnsent = (o: OfficialSend): boolean => ['pending', 'error'].includes(o.status) && !review(o);
/** Está na RNDS, ou pode estar: aceita, saindo agora ou com o resultado incerto. */
export const mayBeThere = (o: OfficialSend): boolean => o.status !== 'skipped' && !isUnsent(o);

/**
 * As linhas da fila de uma aplicação e as do registro original que ela continua, travadas sempre na mesma ordem. A
 * aplicação já está travada por quem chama.
 */
export async function lockSends(
  tx: TenantTransactionClient,
  applicationId: string,
): Promise<{ own: OfficialSend[]; original: OfficialSend[] }> {
  const rows = await tx.$queryRaw<OfficialSend[]>`
    SELECT o.id, o.application_id, o.kind, o.status, o.last_error_code, o.decision, o.corrects_application_id,
           o.replaces_external_id, o.context_sealed, o.deadline_hours
      FROM rnds_outbox o
     WHERE o.application_id = ${applicationId}::uuid
        OR o.application_id = (SELECT c.corrects_application_id FROM rnds_outbox c
                                WHERE c.application_id = ${applicationId}::uuid AND c.kind = 'register')
     ORDER BY o.id FOR UPDATE OF o`;
  return {
    own: rows.filter((o) => o.application_id === applicationId),
    original: rows.filter((o) => o.application_id !== applicationId),
  };
}

/**
 * O que a correção de uma aplicação faz com o registro oficial dela:
 * - `corrects`: o registro original que a aplicação nova continua. Nulo = registro próprio;
 * - `exclusion`: a RNDS já usou a única retificação desta dose. O que está lá espera a decisão de uma pessoa.
 */
export function correctionPlan(sends: { own: readonly OfficialSend[]; original: readonly OfficialSend[] }): {
  corrects: string | null;
  exclusion: boolean;
} {
  const none = { corrects: null, exclusion: false };
  const register = sends.own.find((o) => o.kind === 'register');
  if (!register) return none;
  // Só continua o registro que está, ou pode estar, na RNDS.
  const original = sends.original.find((o) => o.kind === 'register');
  const root = original && mayBeThere(original) ? original.application_id : null;
  // Não saiu: a correção assume o lugar dela, inclusive o do registro que ela já continuava.
  if (isUnsent(register)) return { corrects: root, exclusion: false };
  // Parada por decisão: a de outra via não tem registro nosso; a recusada, ou a que não mudava nada, deixou o original.
  if (register.status === 'skipped')
    return register.decision === 'external' ? none : { corrects: root, exclusion: false };
  if (register.replaces_external_id !== null)
    return register.status === 'confirmed' ? { corrects: null, exclusion: true } : { corrects: root, exclusion: false };
  const replacement = sends.own.find((o) => o.kind === 'replace');
  return replacement?.status === 'confirmed'
    ? { corrects: null, exclusion: true }
    : { corrects: register.application_id, exclusion: false };
}

/** O pedido de exclusão de uma aplicação já estornada: nasce parado, à espera da decisão de uma pessoa. */
export async function openExclusion(
  tx: TenantTransactionClient,
  input: { tenantId: string; unitId: string; applicationId: string },
): Promise<void> {
  const { tenantId, unitId, applicationId } = input;
  await tx.rndsOutbox.createMany({ data: [{ tenantId, unitId, applicationId, kind: 'cancel' }], skipDuplicates: true });
}

/**
 * A correção foi desfeita sem chegar à RNDS. Se nenhuma outra continua o registro original, e ele está (ou pode estar) lá, a
 * exclusão dele passa a esperar a decisão de uma pessoa. Com outra retificação em curso, quem decide é o resultado dela.
 */
export async function leaveOriginal(tx: TenantTransactionClient, originalId: string): Promise<void> {
  const [left] = await tx.$queryRaw<{ tenant_id: string; unit_id: string }[]>`
    SELECT d.tenant_id, d.unit_id FROM rnds_outbox d
      JOIN vaccine_applications a ON a.tenant_id = d.tenant_id AND a.id = d.application_id
     WHERE d.application_id = ${originalId}::uuid AND d.kind = 'register' AND a.reversed_at IS NOT NULL
       AND (d.status IN ('processing', 'confirmed')
         OR (d.status IN ('pending', 'error') AND d.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[])))
       AND NOT EXISTS (
         SELECT 1 FROM rnds_outbox n
           JOIN vaccine_applications x ON x.tenant_id = n.tenant_id AND x.id = n.application_id
          WHERE n.tenant_id = d.tenant_id AND n.corrects_application_id = d.application_id
            AND (x.reversed_at IS NULL OR (n.replaces_external_id IS NOT NULL AND (n.status IN ('processing', 'confirmed')
              OR (n.status IN ('pending', 'error') AND n.last_error_code = ANY(${OFFICIAL_RECORD_REVIEW_CODES}::text[]))))))`;
  if (left) await openExclusion(tx, { tenantId: left.tenant_id, unitId: left.unit_id, applicationId: originalId });
}
