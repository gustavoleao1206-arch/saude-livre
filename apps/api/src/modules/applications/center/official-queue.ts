import type { PiiCipher } from '../../../core/crypto/pii.js';
import type { TenantTransactionClient } from '../../../core/tenancy/tenant-transaction.js';
import {
  correctionPlan,
  isUnsent,
  leaveOriginal,
  lockSends,
  mayBeThere,
  openExclusion,
} from '../../official-records/official-correction.js';

/**
 * O envio ao DataSUS quando o registro de uma dose é corrigido (ADR-0068 e ADR-0072). O que ainda não saiu não sai mais, e
 * o registro certo entra na fila uma vez. Se a RNDS já tem (ou pode ter) o anterior, o certo continua o mesmo registro e
 * sai como a retificação oficial dele. Só quando a RNDS já usou a única retificação da dose é que o anterior ganha o pedido
 * de exclusão, que espera a decisão de uma pessoa. Nada é transmitido aqui.
 *
 * O dono da regra é o envio ao DataSUS (`official-correction.ts`).
 */
export async function requeueRectified(
  tx: TenantTransactionClient,
  pii: PiiCipher,
  input: {
    tenantId: string;
    unitId: string;
    patientId: string;
    fromId: string;
    toId: string;
    userId: string;
    reason: string;
    now: Date;
  },
): Promise<void> {
  const sends = await lockSends(tx, input.fromId);
  const register = sends.own.find((o) => o.kind === 'register');
  // A registrada por outra via não tem o que retificar por aqui, mas o registro certo nasce parado (`previous_record`), como
  // no estorno: o outro sistema ficou com o dado errado, e uma pessoa decide.
  if (!register) return;
  const plan = correctionPlan(sends);
  for (const o of sends.own.filter((s) => s.kind !== 'cancel' && isUnsent(s))) {
    await tx.rndsOutbox.update({ where: { id: o.id }, data: { status: 'skipped', updatedAt: input.now } });
  }
  if (plan.exclusion) {
    await openExclusion(tx, { tenantId: input.tenantId, unitId: input.unitId, applicationId: input.fromId });
  }
  // O contexto (condição e grupo) é da dose: vai com o número do registro novo, porque a abertura confere os dois. Vale o
  // da retificação oficial, quando houve uma: é a resposta que uma pessoa já corrigiu (a mesma ordem do `ria-assembler`).
  // Recusada e abandonada (`keep`), vale a que a RNDS aceitou: a recusada pararia o registro novo sem conserto na tela.
  const owner = { tenantId: input.tenantId, patientId: input.patientId };
  const seal = (data: Record<string, unknown>) =>
    pii.sealNote(owner, 'application_note', JSON.stringify({ ...data, applicationId: input.toId }));
  const sealed =
    sends.own.find((o) => o.kind === 'replace' && o.decision !== 'keep')?.context_sealed ?? register.context_sealed;
  const created = await tx.rndsOutbox.create({
    data: {
      tenantId: input.tenantId,
      applicationId: input.toId,
      unitId: input.unitId,
      kind: 'register',
      deadlineHours: register.deadline_hours,
      contextSealed: sealed
        ? seal(JSON.parse(pii.openNote(owner, 'application_note', sealed)) as Record<string, unknown>)
        : null,
      correctsApplicationId: plan.corrects,
      createdAt: input.now,
      updatedAt: input.now,
      nextAttemptAt: input.now,
    },
    select: { id: true },
  });
  // Quem corrige autoriza a retificação oficial (a mesma permissão, com motivo e confirmação): fica no histórico do envio.
  if (plan.corrects) {
    await tx.rndsEvent.create({
      data: {
        tenantId: input.tenantId,
        applicationId: input.toId,
        outboxId: created.id,
        kind: 'decision',
        occurredAt: input.now,
        actorUserId: input.userId,
        decision: 'replace',
        detailSealed: seal({ reason: input.reason }),
      },
    });
  }
}

/** O envio ao DataSUS quando a aplicação é estornada: nada é excluído lá sem a decisão de uma pessoa (ADR-0066). */
export async function withdrawReversed(
  tx: TenantTransactionClient,
  input: { tenantId: string; unitId: string; applicationId: string; now: Date },
): Promise<void> {
  const { own } = await lockSends(tx, input.applicationId);
  // Estornada antes do envio, nada sai.
  for (const o of own.filter((s) => s.kind !== 'cancel' && isUnsent(s))) {
    await tx.rndsOutbox.update({ where: { id: o.id }, data: { status: 'skipped', updatedAt: input.now } });
  }
  const register = own.find((o) => o.kind === 'register');
  if (!register) return;
  // Já enviada (ou em envio), o cancelamento entra na fila. A registrada por outra via não tem o que cancelar por aqui.
  if (mayBeThere(register)) await openExclusion(tx, input);
  // A correção que não chegou à RNDS: lá continua o registro original, e é sobre ele que a pessoa decide (ADR-0072).
  else if (register.corrects_application_id && register.decision !== 'external')
    await leaveOriginal(tx, register.corrects_application_id);
}
